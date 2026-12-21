/**
 * System routes: /, /index, /health, /healthz, /stats and /favicon.ico.
 *
 * Ported from gfjproxy/routes/system.py. Static files are served by the
 * Workers Static Assets feature (the ./public directory), so only the
 * dynamic pages are handled here.
 */

import { globals } from "../globals.js";
import { renderHealth, renderIndex, renderStats } from "../templates.js";
import { xlog } from "../utils.js";
import { CooldownPolicy, getCooldown } from "../cooldown.js";
import { makeTimestamp, queryStats } from "../statistics.js";

// workerd evaluates Date.now() as ~0 during global scope, so anchor the
// proxy's "uptime" to the first request that reaches this isolate instead.
let FIRST_SEEN = null;

const html = (body, status = 200) =>
  new Response(body, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });

export function redirectTo(location) {
  return new Response(null, { status: 301, headers: { Location: location } });
}

export async function handleIndex(request, storage) {
  const G = globals();

  const requestPath = new URL(request.url).pathname;
  if (requestPath !== "/") {
    return redirectTo("/");
  }

  xlog(null, "Handling index");

  return html(
    renderIndex({
      admin: G.PROXY_ADMIN,
      announcement: await storage.getAnnouncement(),
      title: G.PROXY_NAME,
      version: G.PROXY_VERSION,
    }),
  );
}

export async function handleHealth(request, storage) {
  const G = globals();

  if (FIRST_SEEN === null) {
    FIRST_SEEN = Date.now() / 1000;
  }

  // Counting KV keys is not practical, so keyspace stays at -1
  const keyspace = -1;

  // Bandwidth usage is not available on Cloudflare; -1 marks it unknown
  const usageTotal = -1;

  const cooldownPolicy = CooldownPolicy.parse(G.COOLDOWN);

  const health = {
    admin: G.PROXY_ADMIN,
    bandwidth: usageTotal,
    branch: G.PROXY_BRANCH,
    bwarning: G.BANDWIDTH_WARNING,
    cooldown: getCooldown(cooldownPolicy, null),
    cpolicy: cooldownPolicy.toString(),
    keyspace,
    uptime: Math.floor(Date.now() / 1000 - FIRST_SEEN),
    version: G.PROXY_VERSION,
  };

  if ((request.headers.get("accept") ?? "").split(",")[0] === "text/html") {
    return html(
      renderHealth({
        health,
        title: `Health - ${G.PROXY_NAME}`,
        url: new URL(request.url).origin,
      }),
    );
  }

  // Return health data as JSON
  return Response.json(health, { status: 200 });
}

export async function handleStats(request, kv) {
  const G = globals();

  xlog(null, "Handling stats");

  const timestamp = makeTimestamp();
  const statistics = await queryStats(kv, timestamp);

  const statisticsJson = {};
  for (const [bucket, stats] of statistics) {
    statisticsJson[bucket] = stats;
  }

  if ((request.headers.get("accept") ?? "").split(",")[0] === "text/html") {
    let latestStats = {};
    let statsBegin = "N/A";
    let statsEnd = "N/A";

    if (statistics.length > 0) {
      latestStats = statistics[statistics.length - 1][1];
      statsBegin = statistics[0][0].replace(":stats:", "");
      statsEnd = statistics[statistics.length - 1][0].replace(":stats:", "");
    }

    return html(
      renderStats({
        title: `Statistics - ${G.PROXY_NAME}`,
        url: new URL(request.url).origin,
        statistics: statisticsJson,
        statsBegin: statsBegin.replace("T", " "),
        statsEnd: statsEnd.replace("T", " "),
        latestStats,
      }),
    );
  }

  // Return statistics data as JSON
  return Response.json(statisticsJson, { status: 200 });
}
