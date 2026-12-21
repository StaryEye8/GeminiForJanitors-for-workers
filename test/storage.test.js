/** Storage tests against a minimal in-memory KV mock. */

import { describe, it, expect, beforeEach } from "vitest";

import { KVUserStorage, MemoryUserStorage, UserSettings } from "../src/storage.js";
import { XUID } from "../src/xuid.js";

/** Minimal Workers KV namespace mock. */
class MockKV {
  constructor() {
    this.map = new Map();
  }

  async get(key) {
    return this.map.has(key) ? this.map.get(key) : null;
  }

  async put(key, value) {
    this.map.set(key, value);
  }

  async delete(key) {
    this.map.delete(key);
  }
}

const SALT = "test-salt";

describe("memory_user_storage", () => {
  let storage;
  let xuid;

  beforeEach(async () => {
    storage = new MemoryUserStorage();
    xuid = await XUID.create("api-key", SALT);
  });

  it("starts empty then persists user data", async () => {
    const user = await UserSettings.create(storage, xuid);
    expect(user.exists).toBe(false);

    user.incRcounter();
    user.use_think = true;
    await user.save();

    const user2 = await UserSettings.create(storage, xuid);
    expect(user2.exists).toBe(true);
    expect(user2.getRcounter()).toBe(1);
    expect(user2.use_think).toBe(true);
  });

  it("locks and unlocks", async () => {
    expect(await storage.lock(xuid)).toBe(true);
    expect(await storage.lock(xuid)).toBe(false);
    await storage.unlock(xuid);
    expect(await storage.lock(xuid)).toBe(true);
  });

  it("stores announcements and keyring data", async () => {
    await storage.setAnnouncement("Hello!");
    expect(await storage.getAnnouncement()).toBe("Hello!");
    await storage.setAnnouncement("");
    expect(await storage.getAnnouncement()).toBe("");

    await storage.keyringPut("k", "v");
    expect(await storage.keyringGet("k")).toBe("v");
    expect(await storage.keyringGet("missing")).toBe(null);
  });
});

describe("kv_user_storage", () => {
  let kv;
  let storage;
  let xuid;

  beforeEach(async () => {
    kv = new MockKV();
    storage = new KVUserStorage(kv);
    xuid = await XUID.create("api-key", SALT);
  });

  it("round-trips user data through JSON", async () => {
    const user = await UserSettings.create(storage, xuid);
    expect(user.exists).toBe(false);

    user.incRcounter();
    user.prefill_mode = 3;
    user.advsettings["top_p"] = true;
    await user.save();

    const user2 = await UserSettings.create(storage, xuid);
    expect(user2.exists).toBe(true);
    expect(user2.getRcounter()).toBe(1);
    expect(user2.prefill_mode).toBe(3);
    expect(user2.advsettings["top_p"]).toBe(true);
  });

  it("locks, unlocks and keeps keyring", async () => {
    expect(await storage.lock(xuid)).toBe(true);
    expect(await storage.lock(xuid)).toBe(false);
    await storage.unlock(xuid);
    expect(await storage.lock(xuid)).toBe(true);

    await storage.keyringPut("creds", "{}");
    expect(await storage.keyringGet("creds")).toBe("{}");
  });
});
