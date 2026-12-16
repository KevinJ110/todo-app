const FIREBASE_PROJECT_ID = "todo-app-7fc4b";
const FIREBASE_API_KEY = "AIzaSyBEQr7Fq77i_RtVI7cQNHixLWwLT3vJzkg";
const DOCUMENTS_URL = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents`;

class FirestoreRestError extends Error {
  constructor(message, statusCode, code) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

function firestoreUrl(path, params = {}) {
  const url = new URL(`${DOCUMENTS_URL}${path}`);
  url.searchParams.set("key", FIREBASE_API_KEY);
  for (const [name, value] of Object.entries(params)) {
    if (Array.isArray(value)) value.forEach((item) => url.searchParams.append(name, String(item)));
    else if (value !== undefined && value !== null) url.searchParams.set(name, String(value));
  }
  return url;
}

async function firestoreRequest(path, idToken, options = {}) {
  const url = firestoreUrl(path, options.params);
  const response = await fetch(url, {
    method: options.method || "GET",
    headers: {
      Authorization: `Bearer ${idToken}`,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
    },
    ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    signal: AbortSignal.timeout(options.timeoutMs || 10000),
  });

  if (response.status === 404 && options.allowNotFound) return null;
  if (response.status === 204) return null;

  let payload = null;
  const text = await response.text();
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    const message = payload?.error?.message || "The database request could not be completed.";
    const status = response.status === 403 ? 403 : response.status === 404 ? 404 : response.status >= 500 ? 503 : 400;
    throw new FirestoreRestError(message, status, payload?.error?.status || "FIRESTORE_REQUEST_FAILED");
  }

  return payload;
}

function encodeValue(value) {
  if (value === null) return { nullValue: null };
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "number") {
    return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  }
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encodeValue) } };
  if (typeof value === "object") {
    return { mapValue: { fields: encodeFields(value) } };
  }
  throw new TypeError("Unsupported Firestore value.");
}

function encodeFields(fields) {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, encodeValue(value)]));
}

function decodeValue(value) {
  if (Object.hasOwn(value, "stringValue")) return value.stringValue;
  if (Object.hasOwn(value, "integerValue")) return Number(value.integerValue);
  if (Object.hasOwn(value, "doubleValue")) return value.doubleValue;
  if (Object.hasOwn(value, "booleanValue")) return value.booleanValue;
  if (Object.hasOwn(value, "nullValue")) return null;
  if (Object.hasOwn(value, "timestampValue")) return value.timestampValue;
  if (Object.hasOwn(value, "referenceValue")) return value.referenceValue;
  if (Object.hasOwn(value, "geoPointValue")) return value.geoPointValue;
  if (value.arrayValue) return (value.arrayValue.values || []).map(decodeValue);
  if (value.mapValue) return decodeFields(value.mapValue.fields || {});
  return null;
}

function decodeFields(fields = {}) {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, decodeValue(value)]));
}

function decodeDocument(document) {
  if (!document) return null;
  const id = document.name.split("/").pop();
  return { id, ...decodeFields(document.fields || {}) };
}

module.exports = {
  DOCUMENTS_URL,
  FirestoreRestError,
  decodeDocument,
  decodeFields,
  encodeFields,
  firestoreRequest,
  firestoreUrl,
};
