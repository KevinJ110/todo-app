const assert = require("node:assert/strict");
const test = require("node:test");
const { ApiError } = require("../api/_lib/auth");
const { resolveTaskByTitle, sanitizeTask, validDate, validLocalDateTime } = require("../api/_lib/task-service");

const task = (id, title, status = "To Do") => ({ id, title, status, due: "2026-12-20" });

test("task date and local reminder time validation rejects malformed values", () => {
  assert.equal(validDate("2026-02-28"), true);
  assert.equal(validDate("2026-02-30"), false);
  assert.equal(validDate("2026-2-03"), false);
  assert.equal(validLocalDateTime("2026-12-20T08:00"), true);
  assert.equal(validLocalDateTime("2026-12-20T24:00"), false);
});

test("task updates accept only the explicit writable field allowlist", () => {
  assert.deepEqual(sanitizeTask({ status: "Done" }, { partial: true }), { status: "Done" });
  assert.throws(() => sanitizeTask({ status: "Done", ownerId: "other-user" }, { partial: true }), ApiError);
  assert.throws(() => sanitizeTask({ created: 1 }, { partial: true }), ApiError);
  assert.throws(() => sanitizeTask({ title: "  " }, { partial: true }), /title/i);
});

test("task title matching resolves one result and refuses ambiguous matches", () => {
  const tasks = [task("a", "Submit monthly report"), task("b", "Prepare monthly report")];
  const one = resolveTaskByTitle([tasks[0]], "monthly report");
  assert.equal(one.task.id, "a");
  assert.equal(one.matches.length, 1);

  const ambiguous = resolveTaskByTitle(tasks, "monthly report");
  assert.equal(ambiguous.task, null);
  assert.equal(ambiguous.matches.length, 2);
  assert.match(ambiguous.reason, /more than one/i);
});

test("task title matching does not invent a match", () => {
  const result = resolveTaskByTitle([task("a", "Submit monthly report")], "book dentist");
  assert.equal(result.task, null);
  assert.equal(result.matches.length, 0);
});
