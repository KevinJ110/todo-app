const { getFirebaseAdmin, getWebPushVapidKey } = require("./_lib/firebase-admin");
const { sendJson } = require("./_lib/auth");

module.exports = function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return sendJson(res, 405, { error: "Method not allowed." });
  }
  const vapidKey = getWebPushVapidKey();
  let configured = false;
  if (vapidKey) {
    try {
      getFirebaseAdmin();
      configured = true;
    } catch {
      configured = false;
    }
  }
  return sendJson(res, 200, { configured, vapidKey: configured ? vapidKey : null });
};
