import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createKv, kvFromEnv } from "../lib/kv.mjs";
import { createStore } from "../lib/store.mjs";

const silent = { warn() {}, error() {} };

function memoryKv() {
  const data = new Map();
  return {
    data,
    async get(key) {
      return data.get(key) ?? null;
    },
    async set(key, value) {
      data.set(key, value);
      return "OK";
    },
    async del(key) {
      data.delete(key);
      return 1;
    },
    async setNx(key, value) {
      if (data.has(key)) return null;
      data.set(key, value);
      return "OK";
    },
  };
}

test("KV state survives a new store instance", async () => {
  const dir = mkdtempSync(join(tmpdir(), "arena-kv-"));
  try {
    const kv = memoryKv();

    const a = createStore(join(dir, "a.json"), { kv, log: silent });
    a.state.rooms.r_1 = { id: "r_1", phase: "awaiting_deposits" };
    a.save();
    await a.flushKv();

    const b = createStore(join(dir, "b.json"), { kv, log: silent });
    await b.load();
    assert.deepEqual(b.state.rooms.r_1, { id: "r_1", phase: "awaiting_deposits" });

    b.state.rooms.r_1.phase = "resolved";
    b.save();
    await b.flushKv();

    const c = createStore(join(dir, "c.json"), { kv, log: silent });
    await c.load();
    assert.equal(c.state.rooms.r_1.phase, "resolved");

    await a.acquire();
    assert.ok(kv.data.has("tokenpe-arena:lock"));
    await a.release();
    assert.equal(kv.data.has("tokenpe-arena:lock"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the KV client maps the Upstash REST calls", async () => {
  const calls = [];
  const kv = createKv({
    url: "https://kv.test/",
    token: "tok",
    fetchImpl: async (url, init) => {
      calls.push({ url, method: init?.method || "GET", body: init?.body, auth: init?.headers?.Authorization });
      const result = url.includes("/get/") ? "stored" : "OK";
      return new Response(JSON.stringify({ result }), { status: 200 });
    },
  });

  assert.equal(await kv.get("arena:state"), "stored");
  assert.equal(await kv.set("arena:state", "{}"), "OK");
  assert.equal(await kv.setNx("arena:lock", "nonce", 5000), "OK");
  assert.equal(await kv.del("arena:state"), "OK");

  assert.match(calls[0].url, /^https:\/\/kv\.test\/get\/arena%3Astate$/);
  assert.match(calls[1].url, /^https:\/\/kv\.test\/set\/arena%3Astate$/);
  assert.equal(calls[1].method, "POST");
  assert.equal(calls[1].body, "{}");
  assert.match(calls[2].url, /NX&PX=5000$/);
  assert.equal(calls[2].method, "POST");
  assert.equal(calls[3].url, "https://kv.test/del/arena%3Astate");
  assert.equal(calls[0].auth, "Bearer tok");
});

test("kvFromEnv needs both values", () => {
  assert.equal(kvFromEnv({}), null);
  assert.equal(kvFromEnv({ KV_REST_API_URL: "https://kv.test" }), null);
  assert.ok(
    kvFromEnv({ KV_REST_API_URL: "https://kv.test", KV_REST_API_TOKEN: "tok" }),
  );
});
