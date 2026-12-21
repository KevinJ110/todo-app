const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const test = require("node:test");
const { automationConfigured, createAssertion, sealAction, unsealAction } = require("../api/_lib/tess-browser-automation");

function withServiceConfig(run) {
  const previousUrl = process.env.TESS_BROWSER_AUTOMATION_URL;
  const previousSecret = process.env.TESS_BROWSER_AUTOMATION_SECRET;
  process.env.TESS_BROWSER_AUTOMATION_URL = "https://automation.example.test";
  process.env.TESS_BROWSER_AUTOMATION_SECRET = "test-secret-that-is-at-least-thirty-two-bytes";
  try { return run(); }
  finally {
    if (previousUrl === undefined) delete process.env.TESS_BROWSER_AUTOMATION_URL;
    else process.env.TESS_BROWSER_AUTOMATION_URL = previousUrl;
    if (previousSecret === undefined) delete process.env.TESS_BROWSER_AUTOMATION_SECRET;
    else process.env.TESS_BROWSER_AUTOMATION_SECRET = previousSecret;
  }
}

test("service assertions are short-lived and signed for one user and audience", () => withServiceConfig(() => {
  const token = createAssertion("firebase_user_1", true);
  const [header, payload, signature] = token.split(".");
  const secret = process.env.TESS_BROWSER_AUTOMATION_SECRET;
  const expected = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
  assert.equal(signature, expected);
  const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  assert.equal(claims.sub, "firebase_user_1");
  assert.equal(claims.aud, "tess-browser-automation");
  assert.equal(claims.approved, true);
  assert.ok(claims.exp - claims.iat <= 60);
}));

test("pending browser actions are encrypted at rest", () => withServiceConfig(() => {
  const action = { action: "fill", sessionId: "12345678-1234-1234-1234-123456789012", selector: "#report-name", value: "quarterly report" };
  const sealed = sealAction(action);
  assert.ok(!sealed.includes(action.value));
  assert.deepEqual(unsealAction(sealed), action);
}));

test("browser service refuses non-HTTPS production URLs", () => withServiceConfig(() => {
  process.env.TESS_BROWSER_AUTOMATION_URL = "http://automation.example.test";
  assert.equal(automationConfigured(), false);
}));
