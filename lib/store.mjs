import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const STATE_KEY = "tokenpe-arena:state";
const LOCK_KEY = "tokenpe-arena:lock";
const LOCK_TTL_MS = 60_000;
const COLLECTIONS = ["rooms", "claims", "payments", "tables", "sessions"];
const empty = () => Object.fromEntries(COLLECTIONS.map((key) => [key, {}]));

export function createStore(file, { log = console, kv = null } = {}) {
  const state = empty();
  let dirty = false;
  let timer = null;
  let lockValue = null;

  // Replace in place so the collections captured by createApp keep working.
  function replace(data) {
    for (const key of COLLECTIONS) {
      const target = state[key];
      for (const id of Object.keys(target)) delete target[id];
      Object.assign(target, data?.[key] || {});
    }
  }

  if (!kv) {
    try {
      replace(JSON.parse(readFileSync(file, "utf8")));
    } catch (err) {
      if (err.code !== "ENOENT") log.warn(`arena: could not read ${file}: ${err.message}`);
    }
  }

  function saveNow() {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 2));
    renameSync(tmp, file);
  }

  function save() {
    dirty = true;
    if (kv) return;
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      try {
        saveNow();
      } catch (err) {
        log.error(`arena: could not write ${file}: ${err.message}`);
      }
    }, 25);
    if (typeof timer.unref === "function") timer.unref();
  }

  function flush() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (kv) return;
    try {
      saveNow();
    } catch (err) {
      log.error(`arena: could not write ${file}: ${err.message}`);
    }
  }

  async function load() {
    if (!kv) return;
    const raw = await kv.get(STATE_KEY);
    if (!raw) return;
    try {
      replace(JSON.parse(raw));
    } catch {
      log.warn("arena: KV state is not JSON");
    }
  }

  async function flushKv() {
    if (!kv || !dirty) return;
    await kv.set(STATE_KEY, JSON.stringify(state));
    dirty = false;
  }

  async function acquire() {
    if (!kv) return;
    const nonce = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    for (let i = 0; i < 40; i += 1) {
      const result = await kv.setNx(LOCK_KEY, nonce, LOCK_TTL_MS);
      if (result === "OK" || result === 1 || result === true) {
        lockValue = nonce;
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 50 + Math.random() * 50));
    }
    log.warn("arena: KV lock unavailable; continuing without it");
    lockValue = null;
  }

  async function release() {
    if (!kv || !lockValue) return;
    lockValue = null;
    try {
      await kv.del(LOCK_KEY);
    } catch (err) {
      log.warn(`arena: could not release the KV lock: ${err.message}`);
    }
  }

  return {
    state,
    save,
    flush,
    load,
    flushKv,
    acquire,
    release,
    usingKv: Boolean(kv),
  };
}
