/**
 * XUID tests, ported from tests/test_xuiduser.py.
 *
 * The expected digest below was computed with the original Python
 * implementation (hmac.digest(salt, user, sha256)) so this test also
 * verifies that the WebCrypto port is byte-for-byte compatible.
 */

import { describe, it, expect } from "vitest";

import { XUID, hmacSha256 } from "../src/xuid.js";

///////////////////////////////////////////////////////////////////////////////

// Reference values computed with Python's hmac/hashlib on:
//   salt = "0123456789abcdef0123456789abcdef"
//   user = "test-api-key"
const TEST_SALT = "0123456789abcdef0123456789abcdef";
const TEST_USER = "test-api-key";
const TEST_RAW_HEX = "c0aab9ce30c0f6bfd8ca2a1c6f7df76a461fb65cfb851d86994f026fadbdd72e";
const TEST_B64URL = "wKq5zjDA9r_Yyiocb333akYftlz7hR2GmU8Cb6291y4";

describe("xuid", () => {
  it("matches the Python hmac-sha256 implementation", async () => {
    const raw = await hmacSha256(TEST_SALT, TEST_USER);
    expect(Buffer.from(raw).toString("hex")).toBe(TEST_RAW_HEX);

    const xuid = await XUID.create(TEST_USER, TEST_SALT);
    expect(xuid.toString()).toBe(TEST_B64URL);
    expect(xuid.short()).toBe(TEST_B64URL.slice(0, 8));
  });

  it("same user and same salt are equal", async () => {
    const a = await XUID.create("api-key-a", TEST_SALT);
    const b = await XUID.create("api-key-a", TEST_SALT);
    expect(a.toString()).toBe(b.toString());
  });

  it("different users or salts are not equal", async () => {
    const saltA = "salt-a";
    const saltB = "salt-b";

    const userA = await XUID.create("api-key-a", saltA);
    const userB = await XUID.create("api-key-b", saltB);
    const userA2 = await XUID.create("api-key-a", saltB);

    expect(userA.toString()).not.toBe(userA2.toString());
    expect(userA.toString()).not.toBe(userB.toString());
  });

  it("refuses comparison with non-XUID values", async () => {
    const xuid = await XUID.create("api-key-a", TEST_SALT);
    expect(() => xuid.equals(null)).toThrow(TypeError);
  });

  it("pretty-prints for logs", async () => {
    const xuid = await XUID.create(TEST_USER, TEST_SALT);
    expect(xuid.pretty()).toContain(xuid.short());
  });
});
