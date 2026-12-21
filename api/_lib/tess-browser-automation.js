const { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID } = require("node:crypto");
const { ApiError } = require("./auth");

function getServiceConfig() {
  const baseUrl = String(process.env.TESS_BROWSER_AUTOMATION_URL || "").trim().replace(/\/+$/, "");
  const secret = String(process.env.TESS_BROWSER_AUTOMATION_SECRET || "");
  if (!baseUrl || Buffer.byteLength(secret) < 32) return null;
  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return null;
  }
  if ((parsed.protocol !== "https:" && parsed.hostname !== "localhost") || parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  return { baseUrl, secret };
}

function automationConfigured() {
  return Boolean(getServiceConfig());
}

function base64url(value) {
  return Buffer.from(value).toString("base64url");
}

function createAssertion(uid, approved = false) {
  const config = getServiceConfig();
  if (!config) throw new ApiError("Browser automation is not configured on the server.", 503, "AUTOMATION_NOT_CONFIGURED");
  if (typeof uid !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(uid)) {
    throw new ApiError("Your session could not be verified.", 401, "INVALID_SESSION");
  }
  const issuedAt = Math.floor(Date.now() / 1000);
  const claims = {
    iss: "taskflow-tess",
    aud: "tess-browser-automation",
    sub: uid,
    iat: issuedAt,
    exp: issuedAt + 60,
    jti: randomUUID(),
    ...(approved ? { approved: true } : {}),
  };
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64url(JSON.stringify(claims));
  const signingInput = `${header}.${payload}`;
  const signature = createHmac("sha256", config.secret).update(signingInput).digest("base64url");
  return `${signingInput}.${signature}`;
}

async function serviceRequest(uid, method, pathname, body, { approved = false, raw = false, timeoutMs = 25000 } = {}) {
  const config = getServiceConfig();
  if (!config) throw new ApiError("Browser automation is not configured on the server.", 503, "AUTOMATION_NOT_CONFIGURED");
  if (typeof pathname !== "string" || !pathname.startsWith("/") || pathname.startsWith("//")) {
    throw new ApiError("Invalid browser service request.", 400, "INVALID_AUTOMATION_REQUEST");
  }
  let response;
  try {
    response = await fetch(`${config.baseUrl}${pathname}`, {
      method,
      headers: {
        Authorization: `Bearer ${createAssertion(uid, approved)}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
  } catch {
    throw new ApiError("The browser automation service could not be reached.", 503, "AUTOMATION_UNAVAILABLE");
  }
  if (!response.ok) {
    let message = "The browser automation service rejected the request.";
    try {
      const result = await response.json();
      if (typeof result.detail === "string") message = result.detail.slice(0, 240);
    } catch {
      // Keep the external service response opaque if it is not valid JSON.
    }
    throw new ApiError(message, response.status === 401 ? 503 : response.status, "AUTOMATION_REQUEST_FAILED");
  }
  if (raw) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > 20 * 1024 * 1024) throw new ApiError("The browser file exceeds the 20 MB download limit.", 413, "AUTOMATION_FILE_TOO_LARGE");
    return { buffer, contentType: response.headers.get("content-type") || "application/octet-stream", disposition: response.headers.get("content-disposition") || "attachment" };
  }
  return response.json();
}

function sealAction(action) {
  const config = getServiceConfig();
  if (!config) throw new ApiError("Browser automation is not configured on the server.", 503, "AUTOMATION_NOT_CONFIGURED");
  const key = createHash("sha256").update(config.secret).digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(action), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url");
}

function unsealAction(envelope) {
  const config = getServiceConfig();
  if (!config || typeof envelope !== "string" || envelope.length > 12000) throw new ApiError("Pending browser action is invalid or expired.", 400, "INVALID_PENDING_ACTION");
  try {
    const packed = Buffer.from(envelope, "base64url");
    if (packed.length < 29) throw new Error("Invalid sealed value");
    const key = createHash("sha256").update(config.secret).digest();
    const decipher = createDecipheriv("aes-256-gcm", key, packed.subarray(0, 12));
    decipher.setAuthTag(packed.subarray(12, 28));
    const plaintext = Buffer.concat([decipher.update(packed.subarray(28)), decipher.final()]).toString("utf8");
    const action = JSON.parse(plaintext);
    if (!action || typeof action !== "object" || Array.isArray(action)) throw new Error("Invalid sealed action");
    return action;
  } catch {
    throw new ApiError("Pending browser action is invalid or expired.", 400, "INVALID_PENDING_ACTION");
  }
}

module.exports = { automationConfigured, createAssertion, serviceRequest, sealAction, unsealAction };
