const assert = require("node:assert/strict");
const test = require("node:test");
const taskHandler = require("../api/tasks");
const tessHandler = require("../api/tess");
const tessBrowserHandler = require("../api/tess-browser");
const tessBrowserFilesHandler = require("../api/tess-browser-files");
const notificationHandler = require("../api/notifications");

function responseMock() {
  return {
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    end(value) { this.body = value; },
  };
}

test("Firebase Admin JWT dependencies load through CommonJS on supported Node runtimes", () => {
  assert.doesNotThrow(() => require("jwks-rsa"));
  assert.doesNotThrow(() => require("jwks-rsa/src/utils.js"));
  assert.doesNotThrow(() => require("firebase-admin/auth"));
  assert.doesNotThrow(() => require("jsonwebtoken"));
});

test("task, TESS, and notification APIs reject unauthenticated requests before data access", async () => {
  for (const handler of [taskHandler, tessHandler, tessBrowserHandler, notificationHandler]) {
    const response = responseMock();
    await handler({ method: "POST", headers: {}, body: { action: "delete", taskId: "private-task" } }, response);
    assert.equal(response.statusCode, 401);
    const payload = JSON.parse(response.body);
    assert.ok(payload.error);
    assert.notEqual(payload.ok, true);
    assert.equal(response.headers["Cache-Control"], "no-store, max-age=0");
  }
});

test("browser file proxy rejects unauthenticated downloads", async () => {
  const response = responseMock();
  await tessBrowserFilesHandler({ method: "GET", headers: {}, query: {} }, response);
  assert.equal(response.statusCode, 401);
  assert.equal(JSON.parse(response.body).error, "Sign in to continue.");
});

test("TESS browser allowlist accepts hostnames and rejects URLs or local names", () => {
  const cleanAllowedHosts = tessBrowserHandler.cleanAllowedHosts;
  assert.deepEqual(cleanAllowedHosts(["Reports.Example.com", "reports.example.com"]), ["reports.example.com"]);
  assert.throws(() => cleanAllowedHosts(["https://reports.example.com"]), /hostnames only/i);
  assert.throws(() => cleanAllowedHosts(["localhost"]), /hostnames only/i);
});

test("notification preferences validate summary times, quiet hours, and voice response values", () => {
  const cleanSettings = notificationHandler.cleanSettings;
  const defaults = notificationHandler.DEFAULT_SETTINGS;
  const settings = cleanSettings({
    dailySummary: true,
    dailySummaryTime: "08:30",
    quietHoursEnabled: true,
    quietHoursStart: "22:00",
    quietHoursEnd: "07:00",
    voiceReplies: false,
    wakeWordEnabled: true,
  }, defaults);
  assert.equal(settings.dailySummary, true);
  assert.equal(settings.dailySummaryTime, "08:30");
  assert.equal(settings.quietHoursEnabled, true);
  assert.equal(settings.voiceReplies, false);
  assert.equal(settings.wakeWordEnabled, true);
  assert.throws(() => cleanSettings({ wakeWordEnabled: "true" }, defaults), /wake-word preference/i);
  assert.throws(() => cleanSettings({ dailySummaryTime: "25:00" }, defaults), /daily summary time/i);
  assert.throws(() => cleanSettings({ quietHoursStart: "08:00", quietHoursEnd: "08:00" }, defaults), /different start and end/i);
  assert.throws(() => cleanSettings({ voiceReplies: "false" }, defaults), /voice response preference/i);
});
