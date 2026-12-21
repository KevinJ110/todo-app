const assert = require("node:assert/strict");
const test = require("node:test");
const { cleanResult, createTavilySearch, validateSearchQuery } = require("../api/_lib/tavily-search");

test("Tavily queries are trimmed, bounded, and reject control characters", () => {
  assert.equal(validateSearchQuery("  current weather   in Cape Town "), "current weather in Cape Town");
  assert.throws(() => validateSearchQuery("  "), /between 3 and 200 characters/i);
  assert.throws(() => validateSearchQuery("a".repeat(201)), /between 3 and 200 characters/i);
  assert.throws(() => validateSearchQuery("safe\nquery"), /between 3 and 200 characters/i);
});

test("Tavily result cleaning accepts safe web URLs and rejects unsafe or incomplete entries", () => {
  assert.deepEqual(cleanResult({ title: "Example", url: "https://example.com/story#section", content: "Summary" }), {
    title: "Example",
    url: "https://example.com/story",
    summary: "Summary",
  });
  assert.equal(cleanResult({ title: "Bad", url: "javascript:alert(1)", content: "x" }), null);
  assert.equal(cleanResult({ title: "Bad", url: "https://user:pass@example.com/", content: "x" }), null);
  assert.equal(cleanResult({ title: "Missing content", url: "https://example.com" }), null);
});

test("Tavily search keeps credentials server-side and bounds result data", async () => {
  let request;
  const search = createTavilySearch({
    apiKey: "server-secret",
    fetchImpl: async (url, options) => {
      request = { url, options };
      return new Response(JSON.stringify({ results: [
        { title: "A", url: "https://example.com/a", content: "summary" },
        { title: "unsafe", url: "javascript:alert(1)", content: "ignored" },
      ] }), { status: 200, headers: { "Content-Type": "application/json" } });
    },
  });
  const result = await search("  useful query ");
  assert.equal(request.url, "https://api.tavily.com/search");
  assert.equal(request.options.headers.Authorization, "Bearer server-secret");
  assert.equal(JSON.parse(request.options.body).max_results, 5);
  assert.equal(JSON.parse(request.options.body).query, "useful query");
  assert.deepEqual(result.results.map(({ title, url }) => ({ title, url })), [{ title: "A", url: "https://example.com/a" }]);
});

test("Tavily errors are returned without leaking provider responses", async () => {
  const unavailable = createTavilySearch({ apiKey: "configured", fetchImpl: async () => new Response("secret provider detail", { status: 503 }) });
  const result = await unavailable("useful query");
  assert.equal(result.ok, false);
  assert.doesNotMatch(result.error, /secret provider detail/i);
  const unconfigured = await createTavilySearch({ apiKey: "" })("useful query");
  assert.equal(unconfigured.ok, false);
  assert.match(unconfigured.error, /not configured/i);
});
