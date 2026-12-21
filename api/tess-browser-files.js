const { ApiError, sendJson, verifyFirebaseUser } = require("./_lib/auth");
const { serviceRequest } = require("./_lib/tess-browser-automation");

const SAFE_CONTENT_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "application/pdf",
  "text/csv",
  "text/plain",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]);

module.exports = async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return sendJson(res, 405, { error: "Method not allowed." });
  }
  try {
    const principal = await verifyFirebaseUser(req);
    const sessionId = typeof req.query?.sessionId === "string" && /^[0-9a-f-]{36}$/.test(req.query.sessionId) ? req.query.sessionId : "";
    const fileId = typeof req.query?.fileId === "string" && /^[0-9a-f-]{36}$/.test(req.query.fileId) ? req.query.fileId : "";
    if (!sessionId || !fileId) throw new ApiError("Browser file was not found.", 404, "FILE_NOT_FOUND");
    const file = await serviceRequest(principal.uid, "GET", `/sessions/${encodeURIComponent(sessionId)}/files/${encodeURIComponent(fileId)}`, undefined, { raw: true });
    const contentType = SAFE_CONTENT_TYPES.has(file.contentType.split(";")[0].trim().toLowerCase()) ? file.contentType.split(";")[0].trim().toLowerCase() : "application/octet-stream";
    const disposition = /filename\*=UTF-8''([^;]+)/i.exec(file.disposition)?.[1];
    let filename = "tess-browser-file";
    try { if (disposition) filename = decodeURIComponent(disposition); } catch { filename = "tess-browser-file"; }
    filename = filename.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 100) || "tess-browser-file";
    res.statusCode = 200;
    res.setHeader("Content-Type", contentType);
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Content-Length", String(file.buffer.length));
    res.setHeader("Cache-Control", "no-store, max-age=0");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.end(file.buffer);
  } catch (error) {
    const status = error.statusCode || 503;
    return sendJson(res, status, { error: error.message || "Browser file could not be retrieved." });
  }
};
