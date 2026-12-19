const DEFAULT_TIME_ZONE = "Africa/Johannesburg";
const REMINDER_GRACE_MS = 5 * 60 * 1000;
const MANUAL_CATCH_UP_MS = 24 * 60 * 60 * 1000;

function isValidDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}

function isValidTime(value) {
  return typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function validTimeZone(value) {
  if (typeof value !== "string" || value.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function localParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  return Object.fromEntries(parts.filter((part) => part.type !== "literal").map(({ type, value }) => [type, Number(value)]));
}

function localDateTimeToDate(date, time, timeZone) {
  if (!isValidDate(date) || !isValidTime(time) || !validTimeZone(timeZone)) return null;
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  const wallClock = Date.UTC(year, month - 1, day, hour, minute);
  let timestamp = wallClock;

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const parts = localParts(new Date(timestamp), timeZone);
    const representedAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    const correction = wallClock - representedAsUtc;
    if (correction === 0) break;
    timestamp += correction;
  }

  return new Date(timestamp);
}

function localDate(date, timeZone) {
  const parts = localParts(date, timeZone);
  return `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

function isWithinQuietHours(date, settings = {}) {
  if (settings.quietHoursEnabled !== true || !validTimeZone(settings.timeZone) || !isValidTime(settings.quietHoursStart) || !isValidTime(settings.quietHoursEnd) || settings.quietHoursStart === settings.quietHoursEnd) return false;
  const parts = localParts(date, settings.timeZone);
  const minute = parts.hour * 60 + parts.minute;
  const [startHour, startMinute] = settings.quietHoursStart.split(":").map(Number);
  const [endHour, endMinute] = settings.quietHoursEnd.split(":").map(Number);
  const start = startHour * 60 + startMinute;
  const end = endHour * 60 + endMinute;
  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}

function getDueDailySummaryEvent(settings = {}, tasks = [], now = new Date()) {
  if (settings.enabled !== true || settings.dailySummary !== true || !validTimeZone(settings.timeZone) || !isValidTime(settings.dailySummaryTime) || isWithinQuietHours(now, settings)) return null;
  const today = localDate(now, settings.timeZone);
  const scheduledAt = localDateTimeToDate(today, settings.dailySummaryTime, settings.timeZone);
  if (!scheduledAt || scheduledAt > now || now.getTime() - scheduledAt.getTime() > REMINDER_GRACE_MS) return null;
  const pending = tasks.filter((task) => task && task.status !== "Done");
  const dueToday = pending.filter((task) => task.due === today).length;
  const overdue = pending.filter((task) => {
    if (typeof task.due !== "string" || !isValidDate(task.due)) return false;
    const dueTime = isValidTime(task.dueTime) ? task.dueTime : "23:59";
    const dueAt = localDateTimeToDate(task.due, dueTime, settings.timeZone);
    return dueAt && dueAt <= now;
  }).length;
  const taskWord = pending.length === 1 ? "task" : "tasks";
  const body = `You have ${pending.length} pending ${taskWord}; ${dueToday} due today and ${overdue} overdue. Open TaskFlow to review.`;
  return {
    taskId: "",
    kind: "daily-summary",
    scheduledAt: scheduledAt.toISOString(),
    title: "TaskFlow daily summary",
    body: body.slice(0, 240),
    url: "/",
  };
}

function normalizeEvent(task, kind, scheduledAt, title, body) {
  return {
    taskId: task.id,
    kind,
    scheduledAt: scheduledAt.toISOString(),
    title: String(task.title || "TaskFlow task").slice(0, 160),
    body,
  };
}

function getDueReminderEvents(task, settings = {}, now = new Date()) {
  if (!task || task.status === "Done" || task.remEnabled !== true) return [];
  const snoozeUntil = task.remSnoozeUntil ? new Date(task.remSnoozeUntil) : null;
  if (snoozeUntil && !Number.isNaN(snoozeUntil.getTime()) && snoozeUntil > now) return [];

  const timeZone = validTimeZone(task.timeZone) ? task.timeZone : validTimeZone(settings.timeZone) ? settings.timeZone : DEFAULT_TIME_ZONE;
  if (isWithinQuietHours(now, { ...settings, timeZone: validTimeZone(settings.timeZone) ? settings.timeZone : timeZone })) return [];
  const dueDate = typeof task.due === "string" ? task.due : "";
  const dueTime = isValidTime(task.dueTime) ? task.dueTime : "23:59";
  const dueAt = dueDate && isValidDate(dueDate) ? localDateTimeToDate(dueDate, dueTime, timeZone) : null;
  const events = [];

  if (settings.enabled === true && typeof task.remManual === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(task.remManual)) {
    const [date, time] = task.remManual.split("T");
    const scheduledAt = localDateTimeToDate(date, time, timeZone);
    if (scheduledAt && scheduledAt <= now && now.getTime() - scheduledAt.getTime() <= MANUAL_CATCH_UP_MS) {
      events.push(normalizeEvent(task, "manual", scheduledAt, "Task reminder", `Reminder: ${task.title || "your task"}.`));
    }
  }

  if (dueAt && task.dueTime && settings.enabled === true) {
    const requestedLead = Number(task.remLead || settings.leadMinutes || 10);
    const leadMinutes = Number.isFinite(requestedLead) ? Math.max(0, Math.min(1440, requestedLead)) : 10;
    const scheduledAt = new Date(dueAt.getTime() - leadMinutes * 60000);
    if (scheduledAt <= now && now <= dueAt && now.getTime() - scheduledAt.getTime() <= REMINDER_GRACE_MS) {
      events.push(normalizeEvent(task, "before-due", scheduledAt, "Task due soon", `Due soon: ${task.title || "your task"}.`));
    }
  }

  if (dueAt && settings.enabled === true && settings.alertOverdue !== false && now >= dueAt) {
    events.push(normalizeEvent(task, "overdue", dueAt, "Overdue task", `Overdue: ${task.title || "your task"}.`));
  }

  if (settings.enabled === true) {
    const today = localDate(now, timeZone);
    const frequency = task.remFrequency;
    const manualTime = typeof task.remManual === "string" && task.remManual.includes("T") ? task.remManual.split("T")[1] : "09:00";
    const repeatTimes = frequency === "daily"
      ? [manualTime]
      : frequency === "3x"
        ? ["09:00", "13:00", "17:00"]
        : frequency === "4x"
          ? ["09:00", "12:00", "15:00", "18:00"]
          : [];

    for (const time of repeatTimes) {
      if (!isValidTime(time)) continue;
      const scheduledAt = localDateTimeToDate(today, time, timeZone);
      if (scheduledAt && scheduledAt <= now && now.getTime() - scheduledAt.getTime() <= REMINDER_GRACE_MS) {
        events.push(normalizeEvent(task, `repeat-${frequency}`, scheduledAt, "Task reminder", `Reminder: ${task.title || "your task"}.`));
      }
    }
  }

  return events;
}

function reminderEventId(taskPath, event) {
  const { createHash } = require("node:crypto");
  return createHash("sha256").update(`${taskPath}|${event.kind}|${event.scheduledAt}`).digest("hex");
}

module.exports = {
  DEFAULT_TIME_ZONE,
  getDueDailySummaryEvent,
  getDueReminderEvents,
  isWithinQuietHours,
  isValidDate,
  isValidTime,
  localDate,
  localDateTimeToDate,
  reminderEventId,
  validTimeZone,
};
