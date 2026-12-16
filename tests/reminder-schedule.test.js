const assert = require("node:assert/strict");
const test = require("node:test");
const {
  getDueReminderEvents,
  localDateTimeToDate,
  reminderEventId,
} = require("../api/_lib/reminder-schedule");

const settings = { enabled: true, timeZone: "Africa/Johannesburg", leadMinutes: 10, alertOverdue: true };

test("local reminder times are converted using the user's configured timezone", () => {
  const date = localDateTimeToDate("2026-01-01", "08:00", "Africa/Johannesburg");
  assert.equal(date.toISOString(), "2026-01-01T06:00:00.000Z");
});

test("manual push reminder fires once it is due and not before", () => {
  const task = { id: "task-a", title: "Call client", status: "To Do", remEnabled: true, remManual: "2026-12-16T08:00", timeZone: "Africa/Johannesburg" };
  const before = getDueReminderEvents(task, settings, new Date("2026-12-16T05:59:00.000Z"));
  const due = getDueReminderEvents(task, settings, new Date("2026-12-16T06:01:00.000Z"));
  assert.equal(before.length, 0);
  assert.equal(due.some((event) => event.kind === "manual"), true);
});

test("global notification disable prevents scheduled events", () => {
  const task = { id: "task-b", title: "Send report", status: "To Do", remEnabled: true, remManual: "2026-12-16T08:00", timeZone: "Africa/Johannesburg" };
  assert.deepEqual(getDueReminderEvents(task, { ...settings, enabled: false }, new Date("2026-12-16T06:01:00.000Z")), []);
});

test("date-only tasks can receive an overdue reminder after local end of day", () => {
  const task = { id: "task-c", title: "Submit form", status: "To Do", remEnabled: true, due: "2026-12-15", dueTime: "", timeZone: "Africa/Johannesburg" };
  const events = getDueReminderEvents(task, settings, new Date("2026-12-15T22:01:00.000Z"));
  assert.equal(events.some((event) => event.kind === "overdue"), true);
});

test("reminder delivery identifiers are stable for retries", () => {
  const taskPath = "users/user-a/tasks/task-a";
  const event = { kind: "manual", scheduledAt: "2026-12-16T06:00:00.000Z" };
  assert.equal(reminderEventId(taskPath, event), reminderEventId(taskPath, event));
  assert.notEqual(reminderEventId(taskPath, event), reminderEventId(taskPath, { ...event, kind: "overdue" }));
});
