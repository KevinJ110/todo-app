const assert = require("node:assert/strict");
const test = require("node:test");

const voiceModule = import("../public/js/tess-voice.mjs");

test("wake phrase matcher only accepts TESS at the beginning", async () => {
  const { matchTessWakePhrase } = await voiceModule;
  assert.deepEqual(matchTessWakePhrase("Hey Tess, add a task"), { detected: true, command: "add a task" });
  assert.deepEqual(matchTessWakePhrase("TESS what should I focus on?"), { detected: true, command: "what should I focus on" });
  assert.deepEqual(matchTessWakePhrase("I spoke to Tess about work"), { detected: false, command: "" });
  assert.deepEqual(matchTessWakePhrase("Tess"), { detected: true, command: "" });
});

test("voice session pauses, resumes, and stops without losing explicit state", async () => {
  const { createTessVoiceSession } = await voiceModule;
  const instances = [];
  const statuses = [];
  class Recognition {
    constructor() { instances.push(this); }
    start() { this.started = true; this.onstart?.(); }
    stop() { this.stopped = true; this.onend?.(); }
  }
  const windowRef = {
    SpeechRecognition: Recognition,
    navigator: { language: "en-US" },
    isSecureContext: true,
    document: { hidden: false },
    setTimeout(callback) { this.retry = callback; return 1; },
    clearTimeout() {},
  };
  const session = createTessVoiceSession({ windowRef, onStatus: (status) => statuses.push(status) });
  assert.equal(await session.start({ requestPermission: false }), true);
  assert.equal(session.isActive(), true);
  assert.equal(instances.length, 1);
  session.pause();
  assert.equal(instances[0].stopped, true);
  session.resume();
  assert.equal(instances.length, 2);
  session.stop();
  assert.equal(session.isActive(), false);
  assert.match(statuses.at(-1), /listening is off/i);
});

test("permission denial leaves the voice session inactive", async () => {
  const { createTessVoiceSession } = await voiceModule;
  const messages = [];
  class Recognition { start() {} stop() {} }
  const windowRef = {
    SpeechRecognition: Recognition,
    isSecureContext: true,
    navigator: { language: "en-US", mediaDevices: { getUserMedia: async () => { throw Object.assign(new Error("denied"), { name: "NotAllowedError" }); } } },
    document: { hidden: false },
    setTimeout,
    clearTimeout,
  };
  const session = createTessVoiceSession({ windowRef, onStatus: (message) => messages.push(message) });
  assert.equal(await session.start(), false);
  assert.equal(session.isActive(), false);
  assert.match(messages.at(-1), /permission was denied/i);
});
