const assert = require("node:assert/strict");
const test = require("node:test");
const taskHandler = require("../api/tasks");
const tessHandler = require("../api/tess");
const notificationHandler = require("../api/notifications");

function responseMock() {
  return {
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    end(value) { this.body = value; },
  };
}

test("task, TESS, and notification APIs reject unauthenticated requests before data access", async () => {
  for (const handler of [taskHandler, tessHandler, notificationHandler]) {
    const response = responseMock();
    await handler({ method: "POST", headers: {}, body: { action: "delete", taskId: "private-task" } }, response);
    assert.equal(response.statusCode, 401);
    const payload = JSON.parse(response.body);
    assert.ok(payload.error);
    assert.notEqual(payload.ok, true);
    assert.equal(response.headers["Cache-Control"], "no-store, max-age=0");
  }
});
