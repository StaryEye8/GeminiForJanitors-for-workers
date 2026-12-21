/**
 * X-Unique/User Identifier (XUID).
 *
 * Ported from gfjproxy/xuiduser.py. Python's hmac.digest(salt, user, sha256)
 * is replaced with WebCrypto's HMAC-SHA256, which produces identical bytes.
 *
 * XUIDs are a mechanism to anonymously identify unique users from sensitive
 * data. The proxy has no access to any user-unique data or info except their
 * API keys. Hashing an API key with a secret salt gives a unique user ID for
 * program use.
 */

import { base64UrlEncode, utf8Encode } from "./utils.js";

const encoder = new TextEncoder();

/** WebCrypto HMAC-SHA256, equivalent to Python's hmac.digest(salt, msg, "sha256"). */
export async function hmacSha256(salt, message) {
  const saltBytes = typeof salt === "string" ? utf8Encode(salt) : salt;
  const messageBytes = typeof message === "string" ? utf8Encode(message) : message;

  const key = await crypto.subtle.importKey(
    "raw",
    saltBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );

  return new Uint8Array(await crypto.subtle.sign("HMAC", key, messageBytes));
}

// ANSI colors, mirroring the original color palette (minus black/white).
const COLOR_PALETTE = ["\x1b[31m", "\x1b[32m", "\x1b[33m", "\x1b[34m", "\x1b[35m", "\x1b[36m"];
const COLOR_RESET = "\x1b[39m";

export class XUID {
  static LEN_STR = 8;
  static LEN_PRETTY = XUID.LEN_STR + 2;

  /**
   * Use `await XUID.create(user, salt)` instead of the constructor.
   *
   * @param {Uint8Array} xuidRaw Raw HMAC digest bytes.
   */
  constructor(xuidRaw) {
    this._xuidRaw = xuidRaw;
    this._xuidStr = base64UrlEncode(xuidRaw);
  }

  static async create(user, salt) {
    const userStr = typeof user === "string" ? user : new TextDecoder().decode(user);
    const saltStr = typeof salt === "string" ? salt : new TextDecoder().decode(salt);
    return new XUID(await hmacSha256(saltStr, userStr));
  }

  /** Returns the full XUID value as a string, safe to handle and to store. */
  toString() {
    return this._xuidStr;
  }

  /** Returns a shortened XUID value string, with a higher collision risk. */
  short() {
    return this._xuidStr.slice(0, XUID.LEN_STR);
  }

  /** Returns true if both XUIDs represent the same user and salt. */
  equals(other) {
    if (!(other instanceof XUID)) {
      throw new TypeError(`Can't compare a XUID with ${other?.constructor?.name}`);
    }
    return this._xuidStr === other._xuidStr;
  }

  /** Returns a XUID value string that can be used to identify a lock. */
  lockId() {
    return `${this._xuidStr}:lock`;
  }

  /** Returns a prettified, shortened XUID value string, meant for logging. */
  pretty() {
    const color = COLOR_PALETTE[this._xuidRaw[this._xuidRaw.length - 1] % COLOR_PALETTE.length];
    return `${color}<${this.short()}>${COLOR_RESET}`;
  }
}
