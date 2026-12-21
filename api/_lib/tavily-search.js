const MAX_QUERY_LENGTH = 200;
const MAX_RESULTS = 5;
const MAX_RESULT_CONTENT_LENGTH = 700;

function validateSearchQuery(value) {
  if (typeof value !== "string" || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error("Enter a web-search query between 3 and 200 characters.");
  }
  const query = value.trim().replace(/\s+/g, " ");
  if (query.length < 3 || query.length > MAX_QUERY_LENGTH) {
    throw new Error("Enter a web-search query between 3 and 200 characters.");
  }
  return query;
}

function cleanResult(result) {
  if (!result || typeof result !== "object" || typeof result.url !== "string") return null;
  let url;
  try {
    url = new URL(result.url);
  } catch {
    return null;
  }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return null;
  url.hash = "";
  const title = typeof result.title === "string" ? result.title.trim().slice(0, 180) : "";
  const content = typeof result.content === "string" ? result.content.trim().slice(0, MAX_RESULT_CONTENT_LENGTH) : "";
  if (!title || !content) return null;
  return { title, url: url.toString(), summary: content };
}

function createTavilySearch({ apiKey = process.env.TAVILY_API_KEY, fetchImpl = globalThis.fetch } = {}) {
  return async function searchTavily(input) {
    const query = validateSearchQuery(input);
    if (!apiKey) return { ok: false, error: "Web research is not configured for this account yet." };
    let response;
    try {
      response = await fetchImpl("https://api.tavily.com/search", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          query,
          search_depth: "basic",
          max_results: MAX_RESULTS,
          include_answer: false,
          include_raw_content: false,
          include_images: false,
        }),
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      return { ok: false, error: "Web research is temporarily unavailable. Please try again shortly." };
    }
    if (!response.ok) {
      return { ok: false, error: response.status === 429
        ? "The web-search service is busy. Please try again shortly."
        : "Web research is temporarily unavailable. Please try again shortly." };
    }
    let payload;
    try {
      payload = await response.json();
    } catch {
      return { ok: false, error: "The web-search service returned an invalid response." };
    }
    const results = Array.isArray(payload?.results)
      ? payload.results.map(cleanResult).filter(Boolean).slice(0, MAX_RESULTS)
      : [];
    return { ok: true, query, results };
  };
}

module.exports = { MAX_QUERY_LENGTH, MAX_RESULTS, cleanResult, createTavilySearch, validateSearchQuery };
