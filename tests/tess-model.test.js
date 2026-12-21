const assert = require("node:assert/strict");
const test = require("node:test");
const {
  DEFAULT_PRIMARY_MODEL,
  DEFAULT_FALLBACK_MODEL,
  generateWithFallback,
  getTessModels,
} = require("../api/_lib/tess-model");

test("TESS defaults to zero-cost Gateway chat models with configurable overrides", () => {
  assert.deepEqual(getTessModels({}), {
    primaryModel: DEFAULT_PRIMARY_MODEL,
    fallbackModel: DEFAULT_FALLBACK_MODEL,
  });
  assert.deepEqual(getTessModels({ TESS_MODEL: " custom/model ", TESS_FALLBACK_MODEL: " backup/model " }), {
    primaryModel: "custom/model",
    fallbackModel: "backup/model",
  });
});

test("TESS uses the primary model when it succeeds", async () => {
  const calls = [];
  const output = await generateWithFallback({
    primaryModel: "primary/model",
    fallbackModel: "fallback/model",
    prompt: "conversation prompt",
    generate: async (model, prompt) => {
      calls.push({ model, prompt });
      return { text: "reply" };
    },
  });
  assert.deepEqual(calls, [{ model: "primary/model", prompt: "conversation prompt" }]);
  assert.deepEqual(output, { modelId: "primary/model", result: { text: "reply" } });
});

test("TESS retries with the fallback model and same prompt when the primary is unavailable", async () => {
  const calls = [];
  const prompt = JSON.stringify({ memory: "remembered", history: [{ role: "user", content: "hello" }], message: "hello" });
  const output = await generateWithFallback({
    primaryModel: "primary/model",
    fallbackModel: "fallback/model",
    prompt,
    generate: async (model, input) => {
      calls.push({ model, prompt: input });
      if (model === "primary/model") throw new Error("model unavailable");
      return { text: "fallback reply" };
    },
    shouldFallback: () => true,
  });
  assert.deepEqual(calls, [
    { model: "primary/model", prompt },
    { model: "fallback/model", prompt },
  ]);
  assert.deepEqual(output, { modelId: "fallback/model", result: { text: "fallback reply" } });
});

test("TESS does not retry after a mutation may have run", async () => {
  const error = new Error("primary model failed after a tool effect");
  const calls = [];
  await assert.rejects(generateWithFallback({
    primaryModel: "primary/model",
    fallbackModel: "fallback/model",
    prompt: "same turn",
    generate: async (model) => {
      calls.push(model);
      throw error;
    },
    shouldFallback: () => false,
  }), (received) => received === error);
  assert.deepEqual(calls, ["primary/model"]);
});

test("TESS does not call the same configured model twice", async () => {
  const error = new Error("model unavailable");
  const calls = [];
  await assert.rejects(generateWithFallback({
    primaryModel: "same/model",
    fallbackModel: "same/model",
    prompt: "same turn",
    generate: async (model) => {
      calls.push(model);
      throw error;
    },
  }), (received) => received === error);
  assert.deepEqual(calls, ["same/model"]);
});
