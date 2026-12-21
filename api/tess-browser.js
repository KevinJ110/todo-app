const { domainToASCII } = require("node:url");
const { ApiError, sendJson, verifyFirebaseUser } = require("./_lib/auth");
const { getFirebaseAdmin } = require("./_lib/firebase-admin");
const { automationConfigured, serviceRequest } = require("./_lib/tess-browser-automation");

const DOMAIN_LABEL = /^(?=.{1,63}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

function bodyOf(req) {
  const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError("A browser-automation setting is required.");
  return body;
}

function cleanAllowedHosts(value) {
  if (!Array.isArray(value) || value.length > 10) throw new ApiError("Add up to 10 website domains.");
  const hosts = [];
  for (const item of value) {
    if (typeof item !== "string" || item.length > 253) throw new ApiError("A website domain is invalid.");
    const host = domainToASCII(item.trim().toLowerCase().replace(/\.$/, ""));
    if (!host || host.includes("/") || host.includes(":") || host.split(".").length < 2 || !host.split(".").every((label) => DOMAIN_LABEL.test(label))) {
      throw new ApiError("Enter hostnames only, such as reports.example.com.");
    }
    if (!hosts.includes(host)) hosts.push(host);
  }
  return hosts;
}

function settingsRef(db, uid) {
  return db.doc(`users/${uid}/browserAutomation/preferences`);
}

async function recordHistory(db, uid, entry) {
  await db.collection(`users/${uid}/browserAutomationHistory`).add({
    action: String(entry.action || "unknown").slice(0, 30),
    host: String(entry.host || "").slice(0, 253),
    ok: entry.ok === true,
    createdAt: Date.now(),
  });
}

module.exports = async function handler(req, res) {
  if (!['GET', 'POST', 'DELETE'].includes(req.method)) {
    res.setHeader("Allow", "GET, POST, DELETE");
    return sendJson(res, 405, { error: "Method not allowed." });
  }
  try {
    const principal = await verifyFirebaseUser(req);
    const { db } = getFirebaseAdmin();
    const ref = settingsRef(db, principal.uid);
    const snapshot = await ref.get();
    const saved = snapshot.exists ? snapshot.data() : {};
    const enabled = saved.enabled === true;
    const allowedHosts = Array.isArray(saved.allowedHosts) ? saved.allowedHosts.filter((host) => typeof host === "string").slice(0, 10) : [];

    if (req.method === "GET") {
      let sessions = [];
      let connected = false;
      if (automationConfigured()) {
        try {
          const result = await serviceRequest(principal.uid, "GET", "/sessions", undefined, { timeoutMs: 5000 });
          sessions = Array.isArray(result.sessions) ? result.sessions : [];
          connected = true;
        } catch {
          connected = false;
        }
      }
      let history = [];
      try {
        const recent = await db.collection(`users/${principal.uid}/browserAutomationHistory`).orderBy("createdAt", "desc").limit(20).get();
        history = recent.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
      } catch {
        history = [];
      }
      return sendJson(res, 200, { ok: true, configured: automationConfigured(), connected, enabled, allowedHosts, sessions, history });
    }

    if (req.method === "POST") {
      const body = bodyOf(req);
      if (Object.keys(body).some((key) => !["enabled", "allowedHosts"].includes(key))) throw new ApiError("Unsupported browser setting.");
      const next = { enabled, allowedHosts };
      if (Object.hasOwn(body, "enabled")) {
        if (typeof body.enabled !== "boolean") throw new ApiError("Browser automation status is invalid.");
        if (body.enabled && !automationConfigured()) throw new ApiError("The browser service is not configured yet.", 409, "AUTOMATION_NOT_CONFIGURED");
        next.enabled = body.enabled;
      }
      if (Object.hasOwn(body, "allowedHosts")) next.allowedHosts = cleanAllowedHosts(body.allowedHosts);
      if (next.enabled && !next.allowedHosts.length) throw new ApiError("Add at least one allowed website domain before enabling browser automation.");
      const permissionsChanged = next.enabled !== enabled || JSON.stringify(next.allowedHosts) !== JSON.stringify(allowedHosts);
      await ref.set({ ...next, updatedAt: Date.now() }, { merge: true });
      if (permissionsChanged) await db.doc(`users/${principal.uid}/browserAutomation/pending`).delete().catch(() => undefined);
      if ((!next.enabled || (permissionsChanged && next.allowedHosts.length)) && automationConfigured()) {
        try {
          const response = await serviceRequest(principal.uid, "GET", "/sessions", undefined, { timeoutMs: 5000 });
          for (const session of Array.isArray(response.sessions) ? response.sessions : []) {
            let host = "";
            try { host = new URL(session.url).hostname.toLowerCase(); } catch { /* Invalid status URLs are treated as revoked. */ }
            if (next.enabled && next.allowedHosts.includes(host)) continue;
            try {
              await serviceRequest(principal.uid, "DELETE", `/sessions/${encodeURIComponent(session.sessionId)}`);
              await recordHistory(db, principal.uid, { action: "session_closed", host, ok: true });
            } catch {
              await recordHistory(db, principal.uid, { action: "session_close_failed", host, ok: false });
            }
          }
        } catch {
          // Updated permissions remain saved; expired service sessions are still cleaned up automatically.
        }
      }
      return sendJson(res, 200, { ok: true, ...next });
    }

    const body = bodyOf(req);
    if (Object.keys(body).some((key) => key !== "sessionId")) throw new ApiError("Unsupported session action.");
    const sessionId = typeof body.sessionId === "string" && /^[0-9a-f-]{36}$/.test(body.sessionId) ? body.sessionId : "";
    if (!sessionId) throw new ApiError("Browser session was not found.", 404, "SESSION_NOT_FOUND");
    const session = await serviceRequest(principal.uid, "GET", `/sessions/${encodeURIComponent(sessionId)}/status`);
    await serviceRequest(principal.uid, "DELETE", `/sessions/${encodeURIComponent(sessionId)}`);
    await recordHistory(db, principal.uid, { action: "session_closed", host: (() => { try { return new URL(session.url).hostname; } catch { return ""; } })(), ok: true });
    return sendJson(res, 200, { ok: true, sessionId });
  } catch (error) {
    const status = error.statusCode || (error.name === "SyntaxError" ? 400 : 503);
    return sendJson(res, status, { error: error.message || "Browser automation settings could not be loaded." });
  }
};
module.exports.cleanAllowedHosts = cleanAllowedHosts;
