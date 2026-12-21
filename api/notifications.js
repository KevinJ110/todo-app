const { createHash, randomUUID } = require("node:crypto");
const { ApiError, sendJson, verifyFirebaseUser } = require("./_lib/auth");
const { getFirebaseAdmin } = require("./_lib/firebase-admin");
const { validTimeZone, isValidTime, DEFAULT_TIME_ZONE } = require("./_lib/reminder-schedule");

const DEFAULT_SETTINGS = {
  enabled: false,
  timeZone: DEFAULT_TIME_ZONE,
  leadMinutes: 10,
  alertOverdue: true,
  dailySummary: false,
  dailySummaryTime: "09:00",
  quietHoursEnabled: false,
  quietHoursStart: "22:00",
  quietHoursEnd: "07:00",
  voiceReplies: true,
  wakeWordEnabled: false,
  sound: true,
};

function requestBody(req) {
  const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError("A notification action is required.");
  return body;
}

function subscriptionId(token) {
  return createHash("sha256").update(token).digest("hex");
}

function cleanSettings(input, current = DEFAULT_SETTINGS) {
  const next = { ...current };
  if (Object.hasOwn(input, "enabled")) {
    if (typeof input.enabled !== "boolean") throw new ApiError("Notification status is invalid.");
    next.enabled = input.enabled;
  }
  if (Object.hasOwn(input, "timeZone")) {
    if (!validTimeZone(input.timeZone)) throw new ApiError("Choose a valid time zone.");
    next.timeZone = input.timeZone;
  }
  if (Object.hasOwn(input, "leadMinutes")) {
    const value = Number(input.leadMinutes);
    if (![5, 10, 15, 30].includes(value)) throw new ApiError("Choose a supported reminder lead time.");
    next.leadMinutes = value;
  }
  if (Object.hasOwn(input, "alertOverdue")) {
    if (typeof input.alertOverdue !== "boolean") throw new ApiError("Overdue reminder setting is invalid.");
    next.alertOverdue = input.alertOverdue;
  }
  if (Object.hasOwn(input, "dailySummary")) {
    if (typeof input.dailySummary !== "boolean") throw new ApiError("Daily summary preference is invalid.");
    next.dailySummary = input.dailySummary;
  }
  if (Object.hasOwn(input, "dailySummaryTime")) {
    if (!isValidTime(input.dailySummaryTime)) throw new ApiError("Choose a valid daily summary time.");
    next.dailySummaryTime = input.dailySummaryTime;
  }
  if (Object.hasOwn(input, "quietHoursEnabled")) {
    if (typeof input.quietHoursEnabled !== "boolean") throw new ApiError("Quiet hours preference is invalid.");
    next.quietHoursEnabled = input.quietHoursEnabled;
  }
  for (const key of ["quietHoursStart", "quietHoursEnd"]) {
    if (Object.hasOwn(input, key)) {
      if (!isValidTime(input[key])) throw new ApiError("Choose a valid quiet-hours time.");
      next[key] = input[key];
    }
  }
  if (next.quietHoursStart === next.quietHoursEnd) throw new ApiError("Quiet hours must have different start and end times.");
  if (Object.hasOwn(input, "voiceReplies")) {
    if (typeof input.voiceReplies !== "boolean") throw new ApiError("Voice response preference is invalid.");
    next.voiceReplies = input.voiceReplies;
  }
  if (Object.hasOwn(input, "wakeWordEnabled")) {
    if (typeof input.wakeWordEnabled !== "boolean") throw new ApiError("Wake-word preference is invalid.");
    next.wakeWordEnabled = input.wakeWordEnabled;
  }
  if (Object.hasOwn(input, "sound")) {
    if (typeof input.sound !== "boolean") throw new ApiError("Sound preference is invalid.");
    next.sound = input.sound;
  }
  return next;
}

async function readUserSettings(db, uid) {
  const ref = db.doc(`users/${uid}/notificationSettings/preferences`);
  const snapshot = await ref.get();
  return { ref, settings: { ...DEFAULT_SETTINGS, ...(snapshot.exists ? snapshot.data() : {}) } };
}

async function loadSubscriptions(db, uid) {
  const snapshot = await db.collection(`users/${uid}/pushSubscriptions`).get();
  return snapshot.docs;
}

async function sendTestNotification(messaging, subscriptions, token) {
  if (typeof token !== "string" || token.length < 50 || token.length > 4096) {
    throw new ApiError("Register this device before sending a test notification.", 409, "NO_PUSH_SUBSCRIPTION");
  }
  const subscription = subscriptions.find((document) => document.id === subscriptionId(token));
  if (!subscription || subscription.get("token") !== token) {
    throw new ApiError("This device is not registered for notifications yet.", 409, "NO_PUSH_SUBSCRIPTION");
  }
  try {
    await messaging.send({
      token: subscription.get("token"),
      data: {
        eventId: `test-${randomUUID()}`,
        kind: "test",
        title: "TaskFlow notification test",
        body: "Background notifications are connected on this device.",
        url: "/",
      },
      webpush: { headers: { TTL: "120" } },
    });
  } catch (error) {
    if (["messaging/invalid-registration-token", "messaging/registration-token-not-registered"].includes(error.code)) {
      await subscription.ref.delete().catch(() => undefined);
      throw new ApiError("This device registration expired. Enable notifications again to re-register it.", 409, "PUSH_SUBSCRIPTION_EXPIRED");
    }
    throw new ApiError("The test push could not be delivered. Try again shortly.", 502, "PUSH_DELIVERY_FAILED");
  }
  return { sentToDevices: 1, failedDevices: 0 };
}

module.exports = async function handler(req, res) {
  if (!['GET', 'POST'].includes(req.method)) {
    res.setHeader("Allow", "GET, POST");
    return sendJson(res, 405, { error: "Method not allowed." });
  }

  try {
    const principal = await verifyFirebaseUser(req);
    const { db, messaging } = getFirebaseAdmin();
    const { ref: settingsRef, settings } = await readUserSettings(db, principal.uid);
    const subscriptions = await loadSubscriptions(db, principal.uid);

    if (req.method === "GET") {
      return sendJson(res, 200, {
        ok: true,
        settings: {
          enabled: settings.enabled === true,
          timeZone: validTimeZone(settings.timeZone) ? settings.timeZone : DEFAULT_TIME_ZONE,
          leadMinutes: [5, 10, 15, 30].includes(Number(settings.leadMinutes)) ? Number(settings.leadMinutes) : 10,
          alertOverdue: settings.alertOverdue !== false,
          dailySummary: settings.dailySummary === true,
          dailySummaryTime: isValidTime(settings.dailySummaryTime) ? settings.dailySummaryTime : DEFAULT_SETTINGS.dailySummaryTime,
          quietHoursEnabled: settings.quietHoursEnabled === true,
          quietHoursStart: isValidTime(settings.quietHoursStart) ? settings.quietHoursStart : DEFAULT_SETTINGS.quietHoursStart,
          quietHoursEnd: isValidTime(settings.quietHoursEnd) ? settings.quietHoursEnd : DEFAULT_SETTINGS.quietHoursEnd,
          voiceReplies: settings.voiceReplies !== false,
          sound: settings.sound !== false,
          registeredDevices: subscriptions.length,
        },
      });
    }

    const body = requestBody(req);
    if (body.action === "register") {
      const token = typeof body.token === "string" ? body.token.trim() : "";
      if (token.length < 50 || token.length > 4096) throw new ApiError("The browser returned an invalid push registration.");
      const timeZone = validTimeZone(body.timeZone) ? body.timeZone : DEFAULT_TIME_ZONE;
      const tokenRef = db.doc(`users/${principal.uid}/pushSubscriptions/${subscriptionId(token)}`);
      await Promise.all([
        tokenRef.set({ token, lastSeenAt: new Date(), platform: "web" }, { merge: true }),
        settingsRef.set({ ...cleanSettings({ enabled: true, timeZone }, settings), updatedAt: new Date() }, { merge: true }),
      ]);
      return sendJson(res, 200, { ok: true, registered: true, enabled: true });
    }

    if (body.action === "unregister") {
      const token = typeof body.token === "string" ? body.token.trim() : "";
      if (token.length < 50 || token.length > 4096) throw new ApiError("The browser returned an invalid push registration.");
      await db.doc(`users/${principal.uid}/pushSubscriptions/${subscriptionId(token)}`).delete();
      const remaining = await loadSubscriptions(db, principal.uid);
      const nextSettings = cleanSettings({ enabled: remaining.length > 0 && settings.enabled === true }, settings);
      await settingsRef.set({ ...nextSettings, updatedAt: new Date() }, { merge: true });
      return sendJson(res, 200, { ok: true, registered: remaining.length > 0, enabled: nextSettings.enabled });
    }

    if (body.action === "settings") {
      const changes = cleanSettings(body.settings || {}, settings);
      if (changes.enabled && !subscriptions.length) {
        throw new ApiError("Register this device before enabling background reminders.", 409, "NO_PUSH_SUBSCRIPTION");
      }
      await settingsRef.set({ ...changes, updatedAt: new Date() }, { merge: true });
      return sendJson(res, 200, { ok: true, settings: { ...changes, registeredDevices: subscriptions.length } });
    }

    if (body.action === "test") {
      const result = await sendTestNotification(messaging, subscriptions, body.token);
      return sendJson(res, 200, { ok: true, ...result });
    }

    throw new ApiError("That notification action is not supported.");
  } catch (error) {
    const statusCode = error.statusCode || (error.name === "SyntaxError" ? 400 : 503);
    if (statusCode >= 500) console.error("Notification API operation failed:", error.code || "NOTIFICATION_ERROR");
    return sendJson(res, statusCode, { ok: false, error: error.message || "Notification settings could not be saved." });
  }
};

module.exports.cleanSettings = cleanSettings;
module.exports.DEFAULT_SETTINGS = DEFAULT_SETTINGS;
