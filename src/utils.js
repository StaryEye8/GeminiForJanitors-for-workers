/**
 * Utilities.
 *
 * Ported from gfjproxy/utils.py. Flask's Response objects are replaced with
 * standard Workers `Response` objects; the message-grouping logic of
 * ResponseHelper is ported one-to-one.
 */

///////////////////////////////////////////////////////////////////////////////

export const MessageKind = Object.freeze({
  CHAT: 0,
  ERROR: 1,
  PROXY: 2,
});

export class ResponseMessage {
  constructor(kind, text, statusCode = null) {
    this.kind = kind;
    this.text = text;
    this.statusCode = statusCode;
  }
}

export class ResponseHelper {
  /** Response helper to provide JanitorAI with valid responses. */

  // U+200B ZERO WIDTH SPACE
  static PROXY_TAG_OPEN = "\u200B<proxy>\n";
  static PROXY_TAG_CLOSE = "\n\u200B</proxy>";

  constructor({ useStream = false, wrapErrors = false } = {}) {
    this._messages = [];
    this._status = 200;
    this._useStream = useStream;
    this._wrapErrors = wrapErrors;
  }

  addError(message, statusCode) {
    this._messages.push(
      new ResponseMessage(MessageKind.ERROR, String(message), statusCode),
    );
    this._status = statusCode;
    return this;
  }

  addMessage(...messages) {
    for (const message of messages) {
      this._messages.push(new ResponseMessage(MessageKind.CHAT, String(message)));
    }
    return this;
  }

  addProxyMessage(...messages) {
    for (const message of messages) {
      this._messages.push(new ResponseMessage(MessageKind.PROXY, String(message)));
    }
    return this;
  }

  build() {
    if (this._status !== 200 && this._messages.length === 1) {
      if (this._wrapErrors) {
        return new Response(jsonDumps({ error: this.message.trim() }), {
          status: this._status,
          headers: { "Content-Type": "application/json; charset=utf-8" },
        });
      }
      return new Response(this.message, {
        status: this._status,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    } else if (this._useStream) {
      const payload = jsonDumps({
        choices: [
          {
            index: 0,
            delta: { content: this.message },
            finish_reason: "stop",
          },
        ],
      });
      return new Response(`data: ${payload}\n\ndata: [DONE]\n\n`, {
        status: 200,
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
      });
    } else {
      return new Response(
        jsonDumps({
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: this.message },
              finish_reason: "stop",
            },
          ],
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json; charset=utf-8" },
        },
      );
    }
  }

  buildError(message, statusCode) {
    return this.addError(message, statusCode).build();
  }

  buildMessage(...messages) {
    return this.addMessage(...messages).build();
  }

  get message() {
    if (this._messages.length === 0) return "";

    const proxyOpen = ResponseHelper.PROXY_TAG_OPEN;
    const proxyClose = ResponseHelper.PROXY_TAG_CLOSE;

    if (this._messages.length === 1) {
      const first = this._messages[0];
      if (first.kind === MessageKind.CHAT) return first.text;
      if (first.kind === MessageKind.ERROR) {
        if (this._wrapErrors) {
          return `PROXY ERROR ${first.statusCode}: ${first.text}`;
        }
        return first.text;
      }
      return `${proxyOpen}${first.text}${proxyClose}`;
    }

    const doWrapProxy = (msg) =>
      msg.kind === MessageKind.PROXY || msg.kind === MessageKind.ERROR;

    const result = [];

    let index = 0;
    while (index < this._messages.length) {
      const wrapProxy = doWrapProxy(this._messages[index]);
      let end = index;
      while (end < this._messages.length && doWrapProxy(this._messages[end]) === wrapProxy) {
        end++;
      }
      const group = this._messages.slice(index, end);
      index = end;

      if (wrapProxy) {
        const content = [];
        for (const msg of group) {
          if (msg.kind === MessageKind.ERROR) {
            if (msg.text.startsWith("Error from")) {
              content.push(msg.text);
            } else {
              content.push(`Error ${msg.statusCode}: ${msg.text}`);
            }
          } else {
            // PROXY message
            content.push(msg.text);
          }
        }
        result.push(`${proxyOpen}${content.join("\n")}${proxyClose}`);
      } else {
        // CHAT messages
        result.push(group.map((msg) => msg.text).join("\n"));
      }
    }

    return result.join("\n");
  }

  get status() {
    return this._status;
  }
}

///////////////////////////////////////////////////////////////////////////////

/**
 * Serializes a value like Python's json.dumps() with default separators
 * (", " and ": "), keeping the response bodies byte-compatible with the
 * original Flask proxy.
 */
export function jsonDumps(value) {
  if (value === null || value === undefined) return "null";

  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "number":
      return Number.isFinite(value) ? String(value) : "null";
    case "boolean":
      return value ? "true" : "false";
    case "object": {
      if (Array.isArray(value)) {
        return `[${value.map(jsonDumps).join(", ")}]`;
      }
      const entries = Object.entries(value).map(
        ([key, item]) => `${JSON.stringify(key)}: ${jsonDumps(item)}`,
      );
      return `{${entries.join(", ")}}`;
    }
    default:
      return String(value);
  }
}

///////////////////////////////////////////////////////////////////////////////

/**
 * A normal chat request has 2 or more messages and the first one always has
 * "role" set to "system" (this being the bot description). Meanwhile, a
 * proxy test request looks like this:
 *   {
 *     "max_tokens": 10,
 *     "messages": [{"content": "Just say TEST", "role": "user"}],
 *     "model": "gemini-2.5-pro",
 *     "temperature": 0
 *   }
 * We need to inspect the "messages" key. Everything else can vary.
 * A false negative will lead the request down the regular chat path, which
 * isn't really a big deal, considering the error feedback UI will only fail
 * to display any proxy errors and will show something else instead.
 */
export function isProxyTest(requestJson) {
  const messages = requestJson?.messages;
  if (Array.isArray(messages) && messages.length === 1) {
    const message = messages[0];
    if (message && typeof message === "object") {
      const text = message.content;
      const role = message.role;
      if (text === "Just say TEST" && role === "user") {
        // Yep, looks like a proxy test
        return true;
      }
    }
  }

  // Most likely not a proxy test request
  return false;
}

///////////////////////////////////////////////////////////////////////////////

export function commaSplit(s) {
  return s
    .split(",")
    .map((t) => t.trim())
    .filter((t) => t);
}

///////////////////////////////////////////////////////////////////////////////

/** Returns the current UTC timestamp in fractional seconds. */
export function utcTimestamp() {
  return Date.now() / 1000;
}

///////////////////////////////////////////////////////////////////////////////

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function utf8Encode(input) {
  return textEncoder.encode(input);
}

export function utf8Decode(input) {
  return textDecoder.decode(input);
}

export function base64UrlEncode(input) {
  const bytes = typeof input === "string" ? utf8Encode(input) : input;
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlDecode(input) {
  let padded = typeof input === "string" ? input : utf8Decode(input);
  padded = padded.replace(/-/g, "+").replace(/_/g, "/");
  const padding = padded.length % 4;
  if (padding > 0 && !padded.endsWith("=")) {
    padded += "=".repeat(4 - padding);
  }
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

///////////////////////////////////////////////////////////////////////////////

/**
 * Proxy logging system.
 *
 * Ported from gfjproxy/logging.py, simplified for Workers: console.log lines
 * show up under `wrangler tail` / the Workers dashboard log stream.
 */

const LOG_PAD = 10; // XUID.LEN_PRETTY equivalent filler width

function logTime() {
  const now = new Date();
  return (
    `${now.getUTCFullYear()}` +
    `${String(now.getUTCMonth() + 1).padStart(2, "0")}` +
    `${String(now.getUTCDate()).padStart(2, "0")}T` +
    `${String(now.getUTCHours()).padStart(2, "0")}` +
    `${String(now.getUTCMinutes()).padStart(2, "0")}` +
    `${String(now.getUTCSeconds()).padStart(2, "0")}Z`
  );
}

function fillerFor(user) {
  if (user == null) return "-".repeat(LOG_PAD);
  const xuid = user?.xuid ?? user; // accept UserSettings or XUID
  if (xuid && typeof xuid.pretty === "function") return xuid.pretty();
  return "-".repeat(LOG_PAD);
}

export function xlog(user, msg) {
  const filler = fillerFor(user).padStart(LOG_PAD);
  console.log(`[${logTime()}] ${filler} ${String(msg).trim()}`);
}

export function xlogtime(user, msg, prevTime = null) {
  const currTime = performance.now() / 1000;

  let diffTimeStr = "";
  if (typeof prevTime === "number") {
    diffTimeStr = ` (${(currTime - prevTime).toFixed(1)}s)`;
  }

  xlog(user, msg + diffTimeStr);

  return currTime;
}

///////////////////////////////////////////////////////////////////////////////

/** Build the canonical proxy URL for the current request. */
export function proxyUrlFor(request, G) {
  if (G?.PROXY_URL_OVERRIDE) {
    return G.PROXY_URL_OVERRIDE.replace(/\/+$/, "");
  }
  const url = new URL(request.url);
  return url.origin;
}
