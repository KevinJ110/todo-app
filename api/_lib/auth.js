const { getFirebaseAdmin } = require("./firebase-admin");

class ApiError extends Error {
  constructor(message, statusCode = 400, code = "REQUEST_FAILED") {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.end(JSON.stringify(payload));
}

function getBearerToken(req) {
  const value = req.headers.authorization || "";
  const match = /^Bearer\s+(.+)$/i.exec(value);
  const token = match?.[1]?.trim() || "";
  if (!token || token.length > 5000) {
    throw new ApiError("Sign in to continue.", 401, "UNAUTHENTICATED");
  }
  return token;
}

async function verifyFirebaseUser(req) {
  const idToken = getBearerToken(req);
  const { auth } = getFirebaseAdmin();
  let decoded;
  try {
    decoded = await auth.verifyIdToken(idToken, true);
  } catch {
    throw new ApiError("Your session could not be verified. Please sign in again.", 401, "INVALID_SESSION");
  }
  if (!decoded?.uid || !/^[A-Za-z0-9_-]{1,128}$/.test(decoded.uid)) {
    throw new ApiError("Your session could not be verified.", 401, "INVALID_SESSION");
  }
  return { uid: decoded.uid, idToken, email: decoded.email || "" };
}

module.exports = { ApiError, sendJson, verifyFirebaseUser };
