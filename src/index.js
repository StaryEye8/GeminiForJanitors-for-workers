/**
 * GeminiForJanitors - Google AI Studio Proxy for JanitorAI
 * Cloudflare Workers edition, ported from the original Flask implementation.
 *
 * Entry point: routes requests, applies CORS headers (the original used
 * flask-cors with default settings, i.e. fully open), and flushes queued
 * statistics via ctx.waitUntil.
 */

import { initGlobals, setGlobals, globals } from "./globals.js";
import { KVUserStorage, MemoryUserStorage } from "./storage.js";
import { handleProxy } from "./routes/proxy.js";
import { handleHealth, handleIndex, handleStats } from "./routes/system.js";
import { handleKeyringApi, handleKeyringIndex } from "./routes/keyring.js";
import { flushStats } from "./statistics.js";
import { proxyUrlFor } from "./utils.js";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "DELETE, GET, HEAD, OPTIONS, PATCH, POST, PUT",
  "Access-Control-Max-Age": "86400",
};

function withCors(response, request) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(CORS_HEADERS)) {
    headers.set(key, value);
  }
  if (request.method === "OPTIONS") {
    const requested = request.headers.get("access-control-request-headers");
    headers.set("Access-Control-Allow-Headers", requested || "*");
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function notFound() {
  return new Response(
    "<!doctype html>\n<html lang=\"en\">\n  <head>\n    <meta charset=\"utf-8\" />\n    <title>404 Not Found</title>\n  </head>\n  <body>\n    <h1>404 Not Found</h1>\n  </body>\n</html>",
    {
      status: 404,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    },
  );
}

// Non-persistent fallback used when no KV namespace is bound.
// Like the original LocalUserStorage: per-process and wiped on restart.
const memoryStorage = new MemoryUserStorage();
let warnedNoKV = false;

export default {
  async fetch(request, env, ctx) {
    // Activate the globals for this request (they come from env bindings)
    const G = setGlobals(initGlobals(env));

    if (!env.KV && !warnedNoKV) {
      warnedNoKV = true;
      console.warn(
        "[gfjproxy] No KV namespace bound! Falling back to a non-persistent " +
          "in-memory store: user settings, keyring and statistics will be " +
          "wiped constantly. Run `npx wrangler kv namespace create KV` and " +
          "set its id in wrangler.toml.",
      );
    }
    if (!G.XUID_SECRET) {
      console.warn(
        "[gfjproxy] GFJPROXY_XUID_SECRET is not set. Using a fixed " +
          "development fallback, which is NOT secure. Set it with " +
          "`npx wrangler secret put GFJPROXY_XUID_SECRET`.",
      );
    }

    const storage = env.KV ? new KVUserStorage(env.KV) : memoryStorage;
    const proxyUrl = proxyUrlFor(request, G);

    let response;

    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    try {
      if (method === "OPTIONS") {
        response = new Response(null, { status: 204 });
      } else if (method === "POST" && ["/", "/chat/completions", "/quiet/", "/quiet/chat/completions"].includes(path)) {
        response = await handleProxy(request, storage, proxyUrl);
      } else if (method === "GET" && ["/", "/index", "/index.html"].includes(path)) {
        response = await handleIndex(request, storage);
      } else if (method === "GET" && ["/health", "/healthz"].includes(path)) {
        response = await handleHealth(request, storage);
      } else if (method === "GET" && path === "/stats") {
        response = await handleStats(request, env.KV ?? null);
      } else if (method === "GET" && ["/keyring", "/keyring/", "/keyring/index", "/keyring/index.html"].includes(path)) {
        response = await handleKeyringIndex(request);
      } else if (method === "POST" && path === "/keyring/api") {
        response = await handleKeyringApi(request, storage, proxyUrl);
      } else {
        response = notFound();
      }
    } catch (error) {
      console.error(error?.stack ?? String(error));
      response = new Response("Internal Server Error", {
        status: 500,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }

    // Flush queued statistics in the background (no-op clears the queue
    // when no KV namespace is bound)
    ctx.waitUntil(flushStats(env.KV ?? null));

    return withCors(response, request);
  },
};
