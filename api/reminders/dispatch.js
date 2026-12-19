const { createHash, randomUUID, timingSafeEqual } = require("node:crypto");
const { FieldValue } = require("firebase-admin/firestore");
const { getFirebaseAdmin } = require("../_lib/firebase-admin");
const { sendJson } = require("../_lib/auth");
const { getDueDailySummaryEvent, getDueReminderEvents, reminderEventId, DEFAULT_TIME_ZONE, validTimeZone } = require("../_lib/reminder-schedule");

const LEASE_MS = 90000;
const MAX_ATTEMPTS = 8;

function authorizedCronRequest(req) {
  const expected = process.env.CRON_SECRET || "";
  const provided = req.headers.authorization || "";
  if (!expected || !provided.startsWith("Bearer ")) return false;
  const actualBytes = Buffer.from(provided.slice(7));
  const expectedBytes = Buffer.from(expected);
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes);
}

function productionUrl() {
  const configured = process.env.VERCEL_PROJECT_PRODUCTION_URL || "tess.integratedtechnologysolutions.co.za";
  try {
    return new URL(configured.startsWith("http") ? configured : `https://${configured}`).origin;
  } catch {
    return "https://tess.integratedtechnologysolutions.co.za";
  }
}

function deliveryReference(db, uid, taskPath, event) {
  return db.doc(`users/${uid}/reminderDeliveries/${reminderEventId(taskPath, event)}`);
}

async function claimDelivery(db, reference, now) {
  const leaseId = randomUUID();
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(reference);
    const data = snapshot.exists ? snapshot.data() : {};
    if (data.status === "sent" || (data.status === "failed" && Number(data.attempts || 0) >= MAX_ATTEMPTS)) return null;
    if (data.status === "sending" && data.leaseUntil?.toDate?.() > now) return null;
    if (data.nextAttemptAt?.toDate?.() > now) return null;
    transaction.set(reference, {
      status: "sending",
      leaseId,
      leaseUntil: new Date(now.getTime() + LEASE_MS),
      attempts: Number(data.attempts || 0) + 1,
      sentTokenHashes: Array.isArray(data.sentTokenHashes) ? data.sentTokenHashes : [],
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return { leaseId, sentTokenHashes: Array.isArray(data.sentTokenHashes) ? data.sentTokenHashes : [], attempts: Number(data.attempts || 0) + 1 };
  });
}

async function finishDelivery(db, reference, leaseId, result) {
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(reference);
    if (!snapshot.exists || snapshot.get("leaseId") !== leaseId) return;
    const currentHashes = Array.isArray(snapshot.get("sentTokenHashes")) ? snapshot.get("sentTokenHashes") : [];
    const sentTokenHashes = [...new Set([...currentHashes, ...result.sentTokenHashes])];
    transaction.set(reference, {
      status: result.complete ? "sent" : result.attempts >= MAX_ATTEMPTS ? "failed" : "pending",
      sentTokenHashes,
      leaseId: null,
      leaseUntil: null,
      nextAttemptAt: result.complete || result.attempts >= MAX_ATTEMPTS ? null : new Date(Date.now() + Math.min(15 * 60 * 1000, 30000 * 2 ** Math.max(0, result.attempts - 1))),
      lastErrorCode: result.errorCode || null,
      sentAt: result.complete ? FieldValue.serverTimestamp() : null,
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
  });
}

async function deliverEvent(db, messaging, uid, taskDocument, event, subscriptions, productionOrigin, now) {
  const reference = deliveryReference(db, uid, taskDocument.ref.path, event);
  const claim = await claimDelivery(db, reference, now);
  if (!claim) return false;
  const pending = subscriptions.filter((document) => !claim.sentTokenHashes.includes(document.id));
  if (!pending.length) {
    await finishDelivery(db, reference, claim.leaseId, { complete: true, attempts: claim.attempts, sentTokenHashes: [] });
    return true;
  }

  const newlySent = [];
  let failed = false;
  let lastErrorCode = "";
  const invalidTokenRefs = [];
  const taskId = typeof event.taskId === "string" ? event.taskId : taskDocument.id;
  const eventId = createHash("sha256").update(`${taskDocument.ref.path}|${event.kind}|${event.scheduledAt}`).digest("hex");
  const messageData = {
    eventId,
    kind: event.kind,
    title: event.title,
    body: event.body,
    taskId,
    url: event.url || (taskId ? `/?taskId=${encodeURIComponent(taskId)}` : "/"),
  };

  for (let offset = 0; offset < pending.length; offset += 500) {
    const chunk = pending.slice(offset, offset + 500);
    try {
      const response = await messaging.sendEachForMulticast({
        tokens: chunk.map((document) => document.get("token")),
        data: messageData,
        webpush: { headers: { TTL: "86400" } },
      });
      response.responses.forEach((item, index) => {
        if (item.success) newlySent.push(chunk[index].id);
        else if (["messaging/invalid-registration-token", "messaging/registration-token-not-registered"].includes(item.error?.code)) invalidTokenRefs.push(chunk[index].ref);
        else {
          failed = true;
          lastErrorCode = item.error?.code || "PUSH_SEND_FAILED";
        }
      });
    } catch (error) {
      failed = true;
      lastErrorCode = error.code || "PUSH_SEND_FAILED";
    }
  }

  if (invalidTokenRefs.length) await Promise.all(invalidTokenRefs.map((reference) => reference.delete().catch(() => undefined)));
  const allSent = !failed && newlySent.length === pending.length;
  await finishDelivery(db, reference, claim.leaseId, {
    complete: allSent,
    attempts: claim.attempts,
    sentTokenHashes: newlySent,
    errorCode: lastErrorCode,
  });
  return allSent;
}

async function loadSettingsAndSubscriptions(db, uid, cache) {
  if (!cache.has(uid)) {
    cache.set(uid, (async () => {
      const [settingsSnapshot, subscriptionsSnapshot] = await Promise.all([
        db.doc(`users/${uid}/notificationSettings/preferences`).get(),
        db.collection(`users/${uid}/pushSubscriptions`).get(),
      ]);
      const settings = settingsSnapshot.exists ? settingsSnapshot.data() : {};
      return {
        settings: {
          enabled: settings.enabled === true,
          timeZone: validTimeZone(settings.timeZone) ? settings.timeZone : DEFAULT_TIME_ZONE,
          leadMinutes: [5, 10, 15, 30].includes(Number(settings.leadMinutes)) ? Number(settings.leadMinutes) : 10,
          alertOverdue: settings.alertOverdue !== false,
          dailySummary: settings.dailySummary === true,
          dailySummaryTime: typeof settings.dailySummaryTime === "string" ? settings.dailySummaryTime : "09:00",
          quietHoursEnabled: settings.quietHoursEnabled === true,
          quietHoursStart: typeof settings.quietHoursStart === "string" ? settings.quietHoursStart : "22:00",
          quietHoursEnd: typeof settings.quietHoursEnd === "string" ? settings.quietHoursEnd : "07:00",
        },
        subscriptions: subscriptionsSnapshot.docs.filter((document) => typeof document.get("token") === "string"),
      };
    })());
  }
  return cache.get(uid);
}

async function runDispatch() {
  const { db, messaging } = getFirebaseAdmin();
  const now = new Date();
  const snapshot = await db.collectionGroup("tasks").where("remEnabled", "==", true).get();
  const userCache = new Map();
  const counts = { scanned: snapshot.size, considered: 0, sentEvents: 0, dailySummarySent: 0, skipped: 0, failedEvents: 0 };

  for (const taskDocument of snapshot.docs) {
    const pathParts = taskDocument.ref.path.split("/");
    const userDocument = taskDocument.ref.parent.parent;
    if (pathParts.length !== 4 || pathParts[0] !== "users" || pathParts[2] !== "tasks" || !userDocument) {
      counts.skipped += 1;
      continue;
    }
    const uid = userDocument.id;
    const task = { id: taskDocument.id, ...taskDocument.data() };
    if (task.status === "Done" || task.remEnabled !== true) {
      counts.skipped += 1;
      continue;
    }
    const { settings, subscriptions } = await loadSettingsAndSubscriptions(db, uid, userCache);
    if (!settings.enabled || !subscriptions.length) {
      counts.skipped += 1;
      continue;
    }
    counts.considered += 1;
    const events = getDueReminderEvents(task, settings, now);
    for (const event of events) {
      try {
        const delivered = await deliverEvent(db, messaging, uid, taskDocument, event, subscriptions, productionUrl(), now);
        if (delivered) counts.sentEvents += 1;
        else counts.skipped += 1;
      } catch (error) {
        counts.failedEvents += 1;
        console.error("Reminder delivery failed:", error.code || "PUSH_SEND_FAILED");
      }
    }
  }

  const summaryPreferences = await db.collectionGroup("notificationSettings").where("dailySummary", "==", true).get();
  for (const preference of summaryPreferences.docs) {
    const pathParts = preference.ref.path.split("/");
    if (pathParts.length !== 4 || pathParts[0] !== "users" || pathParts[2] !== "notificationSettings" || pathParts[3] !== "preferences") continue;
    const uid = pathParts[1];
    try {
      const { settings, subscriptions } = await loadSettingsAndSubscriptions(db, uid, userCache);
      if (!settings.enabled || !settings.dailySummary || !subscriptions.length || !getDueDailySummaryEvent(settings, [], now)) continue;
      const taskSnapshot = await db.collection(`users/${uid}/tasks`).get();
      const event = getDueDailySummaryEvent(settings, taskSnapshot.docs.map((document) => ({ id: document.id, ...document.data() })), now);
      if (!event) continue;
      const summaryTask = { id: "daily-summary", ref: db.doc(`users/${uid}/tasks/daily-summary`) };
      const delivered = await deliverEvent(db, messaging, uid, summaryTask, event, subscriptions, productionUrl(), now);
      if (delivered) {
        counts.sentEvents += 1;
        counts.dailySummarySent += 1;
      } else counts.skipped += 1;
    } catch (error) {
      counts.failedEvents += 1;
      console.error("Daily summary delivery failed:", error.code || "PUSH_SEND_FAILED");
    }
  }
  return counts;
}

module.exports = async function handler(req, res) {
  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", "GET, POST");
    return sendJson(res, 405, { error: "Method not allowed." });
  }
  if (!process.env.CRON_SECRET) return sendJson(res, 503, { error: "The reminder scheduler is not configured." });
  if (!authorizedCronRequest(req)) return sendJson(res, 401, { error: "Unauthorized." });

  try {
    const counts = await runDispatch();
    return sendJson(res, 200, { ok: true, ...counts });
  } catch (error) {
    console.error("Reminder dispatch failed:", error.code || "SCHEDULER_ERROR");
    return sendJson(res, error.statusCode || 503, { ok: false, error: "The reminder batch could not be completed." });
  }
};

module.exports.runDispatch = runDispatch;
module.exports.authorizedCronRequest = authorizedCronRequest;
