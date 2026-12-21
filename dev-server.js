"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const publicDirectory = path.join(__dirname, "public");
const maxRequestBytes = 1024 * 1024;
const apiHandlers = new Map([
  ["/api/tasks", require("./api/tasks")],
  ["/api/tess", require("./api/tess")],
  ["/api/tess-browser", require("./api/tess-browser")],
  ["/api/tess-browser-files", require("./api/tess-browser-files")],
  ["/api/notifications", require("./api/notifications")],
  ["/api/notifications-config", require("./api/notifications-config")],
  ["/api/reminders/dispatch", require("./api/reminders/dispatch")],
]);
const contentTypes = new Map([
  [".css", "text/css; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".ico", "image/x-icon"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".mp3", "audio/mpeg"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".webmanifest", "application/manifest+json; charset=utf-8"],
  [".webp", "image/webp"],
]);

function sendJson(response, statusCode, payload) {
  response.statusCode = statusCode;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", "no-store, max-age=0");
  response.end(JSON.stringify(payload));
}

async function parseRequestBody(request, response) {
  const chunks = [];
  let totalBytes = 0;

  for await (const chunk of request) {
    totalBytes += chunk.length;
    if (totalBytes > maxRequestBytes) {
      sendJson(response, 413, { error: "Request body is too large." });
      return false;
    }
    chunks.push(chunk);
  }

  if (totalBytes === 0) {
    request.body = undefined;
    return true;
  }

  const rawBody = Buffer.concat(chunks).toString("utf8");
  if (!String(request.headers["content-type"] || "").includes("application/json")) {
    request.body = rawBody;
    return true;
  }

  try {
    request.body = JSON.parse(rawBody);
    return true;
  } catch {
    sendJson(response, 400, { error: "Request body must be valid JSON." });
    return false;
  }
}

function resolveStaticFile(pathname) {
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    return null;
  }

  const relativePath = decodedPath === "/" ? "index.html" : decodedPath.slice(1);
  const filePath = path.resolve(publicDirectory, relativePath);
  if (filePath !== publicDirectory && !filePath.startsWith(`${publicDirectory}${path.sep}`)) {
    return null;
  }
  return filePath;
}

function createServer() {
  return http.createServer(async (request, response) => {
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("X-Frame-Options", "SAMEORIGIN");
    response.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");

    let requestUrl;
    try {
      requestUrl = new URL(request.url || "/", "http://localhost");
    } catch {
      sendJson(response, 400, { error: "Invalid request URL." });
      return;
    }

    const apiHandler = apiHandlers.get(requestUrl.pathname);
    if (apiHandler) {
      request.query = Object.fromEntries(requestUrl.searchParams);
      if (!(await parseRequestBody(request, response))) return;
      try {
        await apiHandler(request, response);
      } catch {
        if (!response.writableEnded) sendJson(response, 500, { error: "Internal server error." });
      }
      return;
    }

    if (requestUrl.pathname.startsWith("/api/")) {
      sendJson(response, 404, { error: "Not found." });
      return;
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      response.setHeader("Allow", "GET, HEAD");
      sendJson(response, 405, { error: "Method not allowed." });
      return;
    }

    const filePath = resolveStaticFile(requestUrl.pathname);
    if (!filePath) {
      sendJson(response, 400, { error: "Invalid file path." });
      return;
    }

    let fileStat;
    try {
      fileStat = await fs.promises.stat(filePath);
    } catch {
      sendJson(response, 404, { error: "Not found." });
      return;
    }

    if (!fileStat.isFile()) {
      sendJson(response, 404, { error: "Not found." });
      return;
    }

    response.statusCode = 200;
    response.setHeader("Content-Type", contentTypes.get(path.extname(filePath)) || "application/octet-stream");
    response.setHeader("Content-Length", fileStat.size);
    response.setHeader("Cache-Control", "no-cache");
    if (request.method === "HEAD") {
      response.end();
      return;
    }

    fs.createReadStream(filePath).on("error", () => response.destroy()).pipe(response);
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || "0.0.0.0";
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535.");
  }
  createServer().listen(port, host, () => {
    process.stdout.write(`TaskFlow preview server listening on ${host}:${port}\n`);
  });
}

module.exports = { createServer };
