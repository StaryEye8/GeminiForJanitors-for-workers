/**
 * Proxy statistics.
 *
 * Ported from gfjproxy/statistics.py. Redis hashes are replaced with one
 * Workers KV key per bucket holding a JSON object of counters.
 *
 * To avoid a KV round-trip per tracked event, events are queued per request
 * (trackStats) and flushed once at the end of the request (flushStats),
 * usually through `ctx.waitUntil`. Like the rest of the KV-backed state,
 * counters are eventually consistent.
 */

import { globals } from "./globals.js";

let BUCKET_INTERVAL = 30 * 60; // Half an hour in seconds
let BUCKET_LIFESPAN = 25 * 60 * 60; // Bucket expiry in seconds (25 hours)

///////////////////////////////////////////////////////////////////////////////

export function makeStatsBucket(timestamp) {
  // strftime(":stats:%Y-%m-%dT%H:%M", gmtime(timestamp))
  const date = new Date(timestamp * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return (
    ":stats:" +
    `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`
  );
}

export function makeTimestamp() {
  return Math.floor(Date.now() / 1000 / BUCKET_INTERVAL) * BUCKET_INTERVAL;
}

///////////////////////////////////////////////////////////////////////////////

/**
 * Pending statistics for the current request.
 * Map<bucketName, Map<statKey, count>>
 */
let pending = new Map();

/** Queues the given statistic key (e.g. "g.failed.client") for flushing. */
export function trackStats(fullKey, timestamp = null) {
  if (!fullKey) return;

  if (timestamp === null) {
    timestamp = makeTimestamp();
  }

  const bucket = makeStatsBucket(timestamp);
  const subKeys = fullKey.split(".");

  let counts = pending.get(bucket);
  if (!counts) {
    counts = new Map();
    pending.set(bucket, counts);
  }

  for (let i = 1; i <= subKeys.length; i++) {
    const key = subKeys.slice(0, i).join(".");
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
}

/**
 * Flushes all queued statistics into the KV namespace.
 * Call once per request via `ctx.waitUntil(flushStats(env))`.
 */
export async function flushStats(kv) {
  if (!kv || pending.size === 0) {
    pending = new Map();
    return;
  }

  const toWrite = pending;
  pending = new Map();

  for (const [bucket, counts] of toWrite) {
    try {
      // Read-modify-write the bucket
      const existing = await kv.get(bucket);
      let data = {};
      if (typeof existing === "string") {
        try {
          data = JSON.parse(existing);
        } catch {
          data = {};
        }
      }

      for (const [key, count] of counts) {
        data[key] = (data[key] ?? 0) + count;
      }

      await kv.put(bucket, JSON.stringify(data), { expirationTtl: BUCKET_LIFESPAN });
    } catch (error) {
      console.error(`[gfjproxy] stats flush failed for ${bucket}: ${error}`);
    }
  }
}

/** For testing only: resets the pending queue. */
export function resetPendingStats() {
  pending = new Map();
}

/** For testing only: returns a snapshot of the pending queue. */
export function pendingStatsSnapshot() {
  const snapshot = {};
  for (const [bucket, counts] of pending) {
    snapshot[bucket] = Object.fromEntries(counts);
  }
  return snapshot;
}

///////////////////////////////////////////////////////////////////////////////

/**
 * Queries the last STATS_DURATION hours of statistics.
 * Returns an array of [bucketName, statsObject], newest first.
 */
export async function queryStats(kv, timestamp = null) {
  if (!kv) {
    return [];
  }

  const G = globals();
  const bucketCount = G.STATS_DURATION * 2; // Number of buckets to keep in storage

  if (timestamp === null) {
    timestamp = makeTimestamp();
  }

  const buckets = [];
  for (let delta = 0; delta < bucketCount; delta++) {
    buckets.push(makeStatsBucket(timestamp - delta * BUCKET_INTERVAL));
  }

  const result = [];
  for (const bucket of buckets) {
    const raw = await kv.get(bucket);
    if (typeof raw !== "string") continue;

    let stats;
    try {
      stats = JSON.parse(raw);
    } catch {
      continue;
    }
    if (stats && typeof stats === "object" && Object.keys(stats).length > 0) {
      result.push([bucket, stats]);
    }
  }

  return result; // already newest-first
}
