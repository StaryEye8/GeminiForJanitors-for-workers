/**
 * Proxy global configuration.
 *
 * Ported from gfjproxy/_globals.py. The Python original reads its
 * configuration from environment variables at import time; on Workers the
 * `env` object is only available per-request, so `initGlobals(env)` must be
 * called once at the start of every fetch (see src/index.js).
 */

import { PRESETS } from "./presets.js";

/** Build a configuration object from a Workers `env` binding. */
export function initGlobals(env = {}) {
  const fallbackEnv = (...names) => {
    for (const name of names) {
      const value = env[name];
      // Check that the variable is not undefined and not the empty string
      if (value !== undefined && value !== null && value !== "") return value;
    }
    return null;
  };

  const intEnv = (value, fallback) => {
    const parsed = parseInt(value, 10);
    return Number.isFinite(parsed) ? parsed : fallback;
  };

  const processTimeout = Math.max(
    intEnv(env.GFJPROXY_PROCESS_TIMEOUT, 120) - 10,
    60,
  );

  return {
    DEVELOPMENT: Boolean(env.GFJPROXY_DEVELOPMENT),

    PRESETS,

    PROXY_AUTHORS: [
      "@undefinedundefined (@undefined_anon on Discord, vu5eruz on GitHub)",
    ],

    PROXY_ADMIN: env.GFJPROXY_ADMIN || "Anonymous",

    PROXY_NAME: "GeminiForJanitors",

    PROXY_BRANCH: env.GFJPROXY_BRANCH || "unknown",

    PROXY_VERSION: env.GFJPROXY_VERSION || "unknown",

    // On Workers the request origin is the canonical proxy URL; this variable
    // only exists to pin it explicitly (used by the keyring and OpenRouter).
    PROXY_URL_OVERRIDE: fallbackEnv("GFJPROXY_EXTERNAL_URL") || "",

    COOLDOWN: env.GFJPROXY_COOLDOWN ?? "0",

    BANDWIDTH_WARNING: intEnv(env.GFJPROXY_BANDWIDTH_WARNING, 2560), // 2.5 GiB in MiB

    XUID_SECRET: env.GFJPROXY_XUID_SECRET || "",

    GEMINI_CLI_CLIENT_ID: env.GFJPROXY_GEMINI_CLI_CLIENT_ID || "",

    GEMINI_CLI_CLIENT_SECRET: env.GFJPROXY_GEMINI_CLI_CLIENT_SECRET || "",

    STATS_DURATION: intEnv(env.GFJPROXY_STATS_DURATION, 24),

    // Workers have no 300s wall-time guarantee like a gunicorn worker;
    // upstream AI requests are capped with an AbortSignal instead.
    PROCESS_TIMEOUT: processTimeout,
  };
}

/** Currently active globals, set by initGlobals() for the current request. */
export let GLOBALS = initGlobals();

/** Activate the given globals for the current request. Returns them. */
export function setGlobals(globals) {
  GLOBALS = globals;
  return GLOBALS;
}

/** The currently active globals. Throws if initGlobals was never called. */
export function globals() {
  return GLOBALS;
}

///////////////////////////////////////////////////////////////////////////////

export const BANNER_VERSION = 35;

/**
 * The proxy banner, sent to new users and after every update.
 *
 * Ported from gfjproxy/_globals.py and adapted for a Cloudflare Workers
 * deployment: the Render-specific hosting notice was replaced.
 */
export function makeBanner(G = globals(), proxyUrl = "") {
  return `***
# **${G.PROXY_NAME}** (${G.PROXY_VERSION} ${G.PROXY_BRANCH})
*Hosted by ${G.PROXY_ADMIN}*

This proxy runs on Cloudflare Workers and it is hosted by its admin.
Make sure to use URLs with low \`bandwidth\` usage!

***

## **Features**

You can use commands and set jailbreaks in your chat. Send a message with \`//help commands\` for more info.

You can use multiple API keys and automatically switch between them. Send a message with \`//help multikey\` for more info.

You can use models from different companies: Cerebras, DeepSeek, Google, Mistral, Nvidia NIM, OpenRouter, and Z.AI. Send a message with \`//help providers\` for more info.

You can see proxy statistics and find out if there are more errors than usual. Open \`${proxyUrl}/stats\` to find out.

You should only see this banner if you are a new user or if there is an update. Send a message with \`//banner\` to see this banner again. Change your proxy URL to \`${proxyUrl}/quiet/\` to disable it.

***

## **Notice**

On **August 1, 2026**, Render will impose a 5 GB bandwidth limit on free instances, which will suspend all public URLs very quickly.
Anyone with knowledge in JavaScript programming can help porting and deploying the proxy to other clouds, such as Netlify, Vercel, or Railway.
Pull requests are welcome at \`https://github.com/vu5eruz/GeminiForJanitors\` for contributions.

***

## **Updates**

## June 19, 2026

● Notice: if you are using API keys that start with \`AIza\`, know that Google will reject them starting September 2026! You are advised to update all your keys to the new \`AQ.\` type!  See https://ai.google.dev/gemini-api/docs/api-key for more info.

## July 28, 2026

● The proxy has had an internal rework and the Gemini provider code was changed. Please report any issues to the Gemini Proxy Guide.

● New command \`//fixturns\` is now available to help deal with "\`requests ending with a model turn are not supported\`" errors!

`;
}
