<div align="center">
  <img src="public/static/gfjproxy.png" alt="Logo" />
  <h1>GeminiForJanitors <sub><small>(Workers Edition)</small></sub></h1>
  <p>Google AI Studio Proxy for JanitorAI, running on Cloudflare Workers</p>
</div>

<hr />

A full JavaScript/Workers port of [vu5eruz/GeminiForJanitors](https://github.com/vu5eruz/GeminiForJanitors)
(the original Python/Flask/Redis implementation). JanitorAI talks to this proxy with an
OpenAI-style chat completion request; the proxy rewrites it for the provider that matches
your API key, applies proxy commands and jailbreak tricks, and returns what JanitorAI
expects.

- [Deploying on Cloudflare](#deploying-on-cloudflare)
- [Configuring JanitorAI](#configuring-janitorai)
- [Configuration reference](#configuration-reference)
- [Running locally](#running-locally)
- [Tests](#tests)
- [Differences from the original](#differences-from-the-original)
- [Repository layout](#repository-layout)

## Deploying on Cloudflare

You need a (free) Cloudflare account and Node.js 18+ with npm on your machine.

### 1. Get the code and log in

```sh
git clone <your fork or copy of this repo>
cd GeminiForJanitors-workers

npx wrangler login
```

### 2. Create the KV namespace

The proxy stores per-user settings, the Gemini CLI keyring and statistics in
Workers KV (this replaces the Redis database of the original):

```sh
npx wrangler kv namespace create KV
```

The command prints a `id = "..."` line. Open `wrangler.toml`, find the
`[[kv_namespaces]]` section and replace the placeholder id with yours.

### 3. Set the XUID secret

The secret salts the anonymous user IDs derived from API keys. Generate a long
random string and set it once:

```sh
npx wrangler secret put GFJPROXY_XUID_SECRET
# paste something like: openssl rand -hex 32
```

Never change this secret afterwards, or every user will be treated as new
(their settings, counters and seen-banner state are keyed by it).

### 4. Set Gemini CLI OAuth credentials (optional)

If you use the Gemini CLI keyring, configure the OAuth client ID and secret
that issued the refresh tokens the keyring will use:

```sh
npx wrangler secret put GFJPROXY_GEMINI_CLI_CLIENT_ID
npx wrangler secret put GFJPROXY_GEMINI_CLI_CLIENT_SECRET
```

These credentials are required for refreshing Gemini CLI tokens. Keep them out
of source control. Other providers do not require them.

### 5. Make the proxy yours and deploy

In `wrangler.toml`, set `GFJPROXY_ADMIN` under `[vars]` to your Discord /
JanitorAI handle or name. Optionally set `GFJPROXY_COOLDOWN` (see below).
Then:

```sh
npx wrangler deploy
```

Wrangler prints your URL, e.g. `https://geminiforjanitors.<your-subdomain>.workers.dev`.
That URL is your proxy URL. `/health` shows a status page and `/stats` the
traffic statistics.

### 6. Optional: your own domain

Workers free plans include a `workers.dev` subdomain. To serve the proxy from
your own domain, add a Custom Domain in the Cloudflare dashboard
(Workers & Pages -> your worker -> Settings -> Domains & Routes) or a
`routes = [{ pattern = "...", custom_domain = true }]` entry in `wrangler.toml`.

## Configuring JanitorAI

Open a chat, open the API settings, add a proxy configuration and fill in:

- **Model Name**: any model in OpenRouter syntax, e.g. `google/gemini-2.5-flash`.
- **Proxy URL**: your deployment URL (use the `/quiet/` suffix to disable the
  banner: `https://.../quiet/`).
- **API Key**: your provider API key (e.g. a Google AI Studio key starting
  with `AIza` or the new `AQ.` keys). Multiple keys can be comma-separated and
  are rotated automatically.

Press Save twice (to help with network errors), reload, make sure the
configuration is Active and press Test. The same guide images referenced by
the original proxy are served from your deployment's front page.

## Configuration reference

Environment variables (`[vars]` in `wrangler.toml`, or per-environment
overrides):

| Variable | Default | Description |
| --- | --- | --- |
| `GFJPROXY_ADMIN` | `Anonymous` | Shown on the front page and the banner. |
| `GFJPROXY_VERSION` | set in `wrangler.toml` | Version string shown in the banner. |
| `GFJPROXY_BRANCH` | `workers` | Branch string shown in the banner. |
| `GFJPROXY_COOLDOWN` | `0` | Cooldown policy in seconds, e.g. `30, 60:70, 90:80` (see below). |
| `GFJPROXY_STATS_DURATION` | `24` | Hours of statistics to keep (buckets of 30 minutes). |
| `GFJPROXY_BANDWIDTH_WARNING` | `2560` | Kept for parity; informational only on Workers. |
| `GFJPROXY_EXTERNAL_URL` | *(empty)* | Pin the proxy URL instead of deriving it per request. Useful with custom domains. |
| `GFJPROXY_PROCESS_TIMEOUT` | `120` | Upstream AI request timeout in seconds (capped to at least 60 internally). |

Secrets (set with `npx wrangler secret put <name>`):

| Secret | Description |
| --- | --- |
| `GFJPROXY_XUID_SECRET` | **Required in production.** Salts anonymous user IDs. |
| `GFJPROXY_GEMINI_CLI_CLIENT_ID` | OAuth client ID for refreshing Gemini CLI credentials; required only for the keyring. |
| `GFJPROXY_GEMINI_CLI_CLIENT_SECRET` | OAuth client secret for refreshing Gemini CLI credentials; required only for the keyring. |

### Cooldown policy

`GFJPROXY_COOLDOWN` accepts the same policy syntax as the original: a
comma-separated list of `duration` or `duration:bandwidth_gib` steps. On
Workers, bandwidth usage is unknown (see below), so it is treated as zero:
plain steps always apply and thresholded steps never do. For example `30`
means "at least 30 seconds between requests per user".

## Running locally

```sh
npm install
npx wrangler dev
```

This serves the worker on `http://localhost:8787` with a simulated local KV
namespace. Without further configuration the proxy warns about the missing
`GFJPROXY_XUID_SECRET` and uses a per-deployment fallback, which is fine for
trying things out but changes user IDs on every restart.

To exercise the real endpoints:

```sh
# front page / health / statistics
curl http://localhost:8787/
curl http://localhost:8787/health
curl http://localhost:8787/stats

# a proxy test against Google with a fake key
curl -X POST http://localhost:8787/ \
  -H "Authorization: Bearer AIzaFAKEKEY" \
  -H "Content-Type: application/json" \
  -d '{"max_tokens":10,"messages":[{"content":"Just say TEST","role":"user"}],"model":"gemini-2.5-flash"}'
```

## Tests

The Python `pytest` suite is partially ported to vitest:

```sh
npm install
npm test
```

Covered: cooldown policy parsing/application, command parsing
(`parse_message`), model message stripping (`strip_message`), the
`ResponseHelper` response formats (including Python-style JSON separators so
response bodies stay byte-compatible), request parsing (`JaiRequest`,
including Mistral model auto-routing), the Mistral provider against a mocked
upstream (success, error payload shapes, timeout, rejection), the XUID HMAC
(verified against a value computed with the original Python implementation),
and the storage layer against an in-memory KV mock.

## Differences from the original

The port keeps behavior bug-for-bug wherever practical (the falsy-zero
`last_seen` quirks, the persona name parsing, response wrapping, and so on),
but the platform differs in a few places:

- **Runtime**: Python 3.13 + Flask + gunicorn/gevent became JavaScript ES
  modules on the Workers runtime. `Dockerfile`, `render.yaml`, the Railway
  instructions and the Colab notebook were dropped; `wrangler.toml` replaces
  them.
- **Storage**: Redis became Workers KV (`KV` binding). Keys map directly:
  `user:<xuid>` (30 day TTL), `lock:<xuid>` (120 s TTL), `keyring:<key>`,
  `announcement` and `stats:<bucket>` (25 h TTL).
  - Locks are best-effort: KV has no atomic compare-and-swap, so two truly
    simultaneous requests from the same user can occasionally both pass the
    lock check. In practice the 403 "concurrent use" guard still works (it is
    exactly what the smoke tests exercise).
  - Statistics are read-modify-write per 30-minute bucket and flushed once per
    request via `ctx.waitUntil`, so counters are eventually consistent.
- **Adaptive cooldown**: the original queried Render's bandwidth API.
  Cloudflare exposes no equivalent here, so usage is treated as zero and the
  policy applies its base (non-thresholded) durations. The
  `GFJPROXY_BANDWIDTH_WARNING` auto-announcement is therefore inert.
- **Cloudflared tunnel**: not needed; `wrangler dev` provides local access and
  Workers are publicly reachable by default.
- **Proxy URL**: derived from each request's origin instead of environment
  variables, unless `GFJPROXY_EXTERNAL_URL` is set. This matters for the
  Gemini CLI keyring (the URL is embedded in generated keys) and the
  OpenRouter `HTTP-Referer` header: if you change domains later, keys minted
  by the keyring belong to the old URL and vice versa.
- **Banner**: the hosting notice was adapted for a Workers deployment.
- **Mistral provider**: the Workers edition adds Mistral La Plateforme
  support, which the original Python proxy does not have. Use `mistral/`
  prefixed API keys (Mistral keys have no distinctive prefix) and models like
  `mistral-large-latest` or `mistral/magistral-medium-latest`. See
  `//help providers` in the proxy for the full list of auto-routed model
  prefixes.
- **Timeouts**: gunicorn's 300 s worker timeout became a
  `GFJPROXY_PROCESS_TIMEOUT`-driven `AbortSignal` on upstream fetches
  (default 120 s).
- **JSON bodies**: serialized with Python-style separators (`, ` / `: `) so
  response payloads remain byte-compatible with the original proxy.

## Repository layout

```
wrangler.toml            Wrangler configuration (vars, KV binding, assets)
package.json             Scripts: dev / deploy / test / tail
public/                  Static assets served directly by Cloudflare
  favicon.ico            (mirrors the original gfjproxy/static/ directory)
  static/...
src/
  index.js               Entry point: routing, CORS, stats flushing
  globals.js             Environment configuration and the banner
  presets.js             The two prompt presets, embedded verbatim
  utils.js               ResponseHelper, JSON/format helpers, logging
  xuid.js                Anonymous user IDs (WebCrypto HMAC-SHA256)
  models.js              JaiMessage / JaiRequest / JaiResult
  commands.js            //command registry, parsing and help texts
  prefill.js             //prefill / //prefill_mode logic
  handlers.js            Provider dispatch and chat message handling
  cooldown.js            Cooldown policy parsing/application
  storage.js             KV-backed and in-memory user storage + UserSettings
  statistics.js          Half-hour statistics buckets on KV
  templates.js           index / health / stats / keyring HTML pages
  routes/
    proxy.js             POST /, /chat/completions, /quiet/, ...
    system.js            GET /, /health, /healthz, /stats
    keyring.js           GET /keyring, POST /keyring/api
  providers/
    client.js            Shared fetch helper (timeouts, headers)
    gemini.js            Google AI (Gemini)
    gemini_cli.js        Gemini CLI (Code Assist) OAuth flow + keyring
    cerebras.js          Cerebras
    deepseek.js          DeepSeek
    mistral.js           Mistral AI (La Plateforme)
    nvidia.js            Nvidia NIM
    openrouter.js        OpenRouter
    z_ai.js              Z.AI
    proxy.js             Testing-only forwarding provider
test/                    vitest suite (ported from the pytest suite)
```

## Credits and license

Everything here is derived from
[vu5eruz/GeminiForJanitors](https://github.com/vu5eruz/GeminiForJanitors) by
@undefinedundefined (@undefined_anon on Discord, vu5eruz on GitHub), licensed
under the MIT license (see `LICENSE.txt`). This Workers port keeps the
project's commands, endpoints and response formats compatible so existing
guides keep working.
