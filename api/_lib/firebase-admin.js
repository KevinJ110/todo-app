const FIREBASE_PROJECT_ID = "todo-app-7fc4b";
let cachedAdmin;

function getFirebaseAdmin() {
  if (cachedAdmin) return cachedAdmin;
  const raw = process.env.FIREBASE_ADMIN_SERVICE_ACCOUNT_JSON;
  if (!raw) {
    const error = new Error("The Firebase server credentials are not configured.");
    error.statusCode = 503;
    error.code = "FIREBASE_ADMIN_NOT_CONFIGURED";
    throw error;
  }

  let serviceAccount;
  try {
    serviceAccount = JSON.parse(raw);
  } catch {
    const error = new Error("The Firebase server credentials are invalid.");
    error.statusCode = 503;
    error.code = "FIREBASE_ADMIN_CONFIGURATION_INVALID";
    throw error;
  }

  if (
    serviceAccount.type !== "service_account" ||
    serviceAccount.project_id !== FIREBASE_PROJECT_ID ||
    typeof serviceAccount.client_email !== "string" ||
    typeof serviceAccount.private_key !== "string"
  ) {
    const error = new Error("The Firebase server credentials do not match the configured project.");
    error.statusCode = 503;
    error.code = "FIREBASE_ADMIN_CONFIGURATION_INVALID";
    throw error;
  }

  const { cert, getApps, initializeApp } = require("firebase-admin/app");
  const { getAuth } = require("firebase-admin/auth");
  const { getFirestore } = require("firebase-admin/firestore");
  const { getMessaging } = require("firebase-admin/messaging");
  const app = getApps().find((entry) => entry.name === "taskflow-admin") || initializeApp({
    credential: cert(serviceAccount),
    projectId: FIREBASE_PROJECT_ID,
  }, "taskflow-admin");

  cachedAdmin = {
    app,
    auth: getAuth(app),
    db: getFirestore(app),
    messaging: getMessaging(app),
  };
  return cachedAdmin;
}

function getWebPushVapidKey() {
  const value = process.env.FIREBASE_WEB_VAPID_KEY || "";
  if (!/^[A-Za-z0-9_-]{80,200}$/.test(value)) return "";
  return value;
}

module.exports = { FIREBASE_PROJECT_ID, getFirebaseAdmin, getWebPushVapidKey };
