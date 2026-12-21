/**
 * User settings storage.
 *
 * Ported from gfjproxy/xuiduser.py and gfjproxy/storage.py. The Python
 * original offered an in-memory storage (development) and a Redis-backed
 * storage (production). On Workers the same interface is implemented twice:
 *
 * - KVUserStorage: backed by a Workers KV namespace (persistent, the
 *   recommended option).
 * - MemoryUserStorage: non-persistent, per-isolate, for quick smoke tests
 *   without a KV namespace.
 *
 * Note on concurrency: KV has no atomic compare-and-swap, so locks are
 * best-effort (a short-lived "lock:<xuid>" key with a TTL). Statistics are
 * also read-modify-write and eventually consistent. This matches the spirit
 * of the original single-instance deployment but is weaker than Redis locks.
 */

import { utcTimestamp } from "./utils.js";

///////////////////////////////////////////////////////////////////////////////

export class UserStorage {
  /** Returns true if the storage is active and can be used. */
  active() {
    throw new Error("UserStorage.active not implemented");
  }

  async getAnnouncement() {
    throw new Error("UserStorage.getAnnouncement not implemented");
  }

  async setAnnouncement(_text) {
    throw new Error("UserStorage.setAnnouncement not implemented");
  }

  /** Gets the user data if they exist in the storage. Returns {data, exists}. */
  async get(_xuid) {
    throw new Error("UserStorage.get not implemented");
  }

  /** Puts the user data into the storage, overwriting any old data. */
  async put(_xuid, _data) {
    throw new Error("UserStorage.put not implemented");
  }

  /** Try locking the storage to prevent concurrent access. */
  async lock(_xuid) {
    throw new Error("UserStorage.lock not implemented");
  }

  /** Unlocks the storage and allows future access. */
  async unlock(_xuid) {
    throw new Error("UserStorage.unlock not implemented");
  }

  /** Gets raw data from the keyring, or null. */
  async keyringGet(_key) {
    throw new Error("UserStorage.keyringGet not implemented");
  }

  /** Puts raw data into the keyring, overwriting any old data. */
  async keyringPut(_key, _data) {
    throw new Error("UserStorage.keyringPut not implemented");
  }
}

///////////////////////////////////////////////////////////////////////////////

export class MemoryUserStorage extends UserStorage {
  constructor() {
    super();
    this._announcement = "";
    this._storage = new Map(); // xuidStr -> data object
    this._keyring = new Map(); // key -> raw string
    this._locks = new Set(); // lock ids
  }

  active() {
    return true;
  }

  async getAnnouncement() {
    return this._announcement;
  }

  async setAnnouncement(text) {
    this._announcement = text ? String(text) : "";
  }

  async get(xuid) {
    const data = this._storage.get(xuid.toString());
    if (data === undefined) return { data: {}, exists: false };
    return { data, exists: true };
  }

  async put(xuid, data) {
    const existed = this._storage.has(xuid.toString());
    this._storage.set(xuid.toString(), data);
    return existed;
  }

  async lock(xuid) {
    const lockId = xuid.lockId();
    if (this._locks.has(lockId)) return false;
    this._locks.add(lockId);
    return true;
  }

  async unlock(xuid) {
    this._locks.delete(xuid.lockId());
  }

  async keyringGet(key) {
    return this._keyring.get(key) ?? null;
  }

  async keyringPut(key, data) {
    this._keyring.set(key, data);
  }
}

///////////////////////////////////////////////////////////////////////////////

const USER_KEY_TTL = 30 * 24 * 60 * 60; // 30 days, arbitrary (as the original)
const LOCK_TTL = 120; // seconds; original used a redis lock with timeout=60

export class KVUserStorage extends UserStorage {
  /** @param {KVNamespace} kv Workers KV namespace binding. */
  constructor(kv) {
    super();
    this._kv = kv;
  }

  active() {
    return true;
  }

  static userKey(xuid) {
    return `user:${xuid.toString()}`;
  }

  static lockKey(xuid) {
    return `lock:${xuid.toString()}`;
  }

  async getAnnouncement() {
    const data = await this._kv.get("announcement");
    return data ?? "";
  }

  async setAnnouncement(text) {
    if (text) {
      await this._kv.put("announcement", String(text));
    } else {
      await this._kv.delete("announcement");
    }
  }

  async get(xuid) {
    const data = await this._kv.get(KVUserStorage.userKey(xuid));
    if (typeof data === "string") {
      return { data: JSON.parse(data), exists: true };
    }
    return { data: {}, exists: false };
  }

  async put(xuid, data) {
    const key = KVUserStorage.userKey(xuid);
    const existed = (await this._kv.get(key)) !== null;
    await this._kv.put(key, JSON.stringify(data), { expirationTtl: USER_KEY_TTL });
    return existed;
  }

  async lock(xuid) {
    const key = KVUserStorage.lockKey(xuid);
    if ((await this._kv.get(key)) !== null) return false;
    // Best-effort: no compare-and-swap on KV, races are possible but rare.
    await this._kv.put(key, "1", { expirationTtl: LOCK_TTL });
    return true;
  }

  async unlock(xuid) {
    await this._kv.delete(KVUserStorage.lockKey(xuid));
  }

  async keyringGet(key) {
    const data = await this._kv.get(`keyring:${key}`);
    return typeof data === "string" ? data : null;
  }

  async keyringPut(key, data) {
    await this._kv.put(`keyring:${key}`, data);
  }
}

///////////////////////////////////////////////////////////////////////////////

export class UserSettings {
  /**
   * User Settings manager class.
   *
   * Use `await UserSettings.create(storage, xuid)`; the constructor is only
   * meant for tests with preloaded data.
   *
   * @param {UserStorage} storage Any UserStorage instance.
   * @param {import("./xuid.js").XUID} xuid XUID of the user.
   */
  constructor(storage, xuid, data = {}, exists = false) {
    this._storage = storage;
    this._xuid = xuid;

    this._data = data;
    this._exists = exists;

    if (!this._exists) {
      this._data["timestamp_first_seen"] = Math.floor(utcTimestamp());
    }

    this._data["version"] = 1;

    this.valid = true;
  }

  static async create(storage, xuid) {
    const { data, exists } = await storage.get(xuid);
    return new UserSettings(storage, xuid, data, exists);
  }

  get exists() {
    return this._exists;
  }

  get xuid() {
    return this._xuid;
  }

  /////////////////////////

  /** Returns the user's request counter. */
  getRcounter() {
    return parseInt(this._data["rcounter"] ?? 0, 10);
  }

  /** Increases the user's request counter by one. */
  incRcounter() {
    this._data["rcounter"] = this.getRcounter() + 1;
  }

  /////////////////////////

  getFlag(name) {
    return Boolean(this._data[name] ?? false);
  }

  setFlag(name, value) {
    this._data[name] = Boolean(value);
  }

  get use_fixturns() {
    return this.getFlag("use_fixturns");
  }
  set use_fixturns(value) {
    this.setFlag("use_fixturns", value);
  }

  get use_btrick() {
    return this.getFlag("use_btrick");
  }
  set use_btrick(value) {
    this.setFlag("use_btrick", value);
  }

  get use_dice_char() {
    return this.getFlag("use_dice_char");
  }
  set use_dice_char(value) {
    this.setFlag("use_dice_char", value);
  }

  get use_noass() {
    return this.getFlag("use_noass");
  }
  set use_noass(value) {
    this.setFlag("use_noass", value);
  }

  get use_nobot() {
    return this.getFlag("use_nobot");
  }
  set use_nobot(value) {
    this.setFlag("use_nobot", value);
  }

  get use_ooctrick() {
    return this.getFlag("use_ooctrick");
  }
  set use_ooctrick(value) {
    this.setFlag("use_ooctrick", value);
  }

  get use_prefill() {
    return this.getFlag("use_prefill");
  }
  set use_prefill(value) {
    this.setFlag("use_prefill", value);
  }

  get use_search() {
    return this.getFlag("use_search");
  }
  set use_search(value) {
    this.setFlag("use_search", value);
  }

  get use_think() {
    return this.getFlag("use_think");
  }
  set use_think(value) {
    this.setFlag("use_think", value);
  }

  /////////////////////////

  get prefill_mode() {
    return parseInt(this._data["prefill_mode"] ?? 0, 10);
  }
  set prefill_mode(value) {
    this._data["prefill_mode"] = parseInt(value, 10);
  }

  get think_text() {
    return String(this._data["think_text"] ?? "remove");
  }
  set think_text(value) {
    this._data["think_text"] = String(value);
  }

  /////////////////////////

  get advsettings() {
    if (typeof this._data["advsettings"] !== "object" || this._data["advsettings"] === null) {
      this._data["advsettings"] = {};
    }
    return this._data["advsettings"];
  }

  /////////////////////////

  lastSeen() {
    const seconds = this._data["timestamp_last_seen"];
    if (seconds) {
      return Math.floor(utcTimestamp() - seconds);
    }
    return null;
  }

  lastSeenMsg() {
    const seconds = this.lastSeen();
    if (seconds) {
      return `last seen ${seconds.toLocaleString("en-US")}s ago`;
    }
    return "not seen before";
  }

  async save() {
    this._data["timestamp_last_seen"] = Math.floor(utcTimestamp());
    await this._storage.put(this._xuid, this._data);
  }

  doShowBanner(bannerVersion) {
    const lastSeenBanner = this._data["banner"] ?? 0;
    if (lastSeenBanner !== bannerVersion) {
      this._data["banner"] = bannerVersion;
      return true;
    }
    return false;
  }
}
