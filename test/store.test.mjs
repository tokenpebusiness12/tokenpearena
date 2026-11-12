import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createStore } from "../lib/store.mjs";

const silent = { warn() {}, error() {} };

test("state survives a restart", () => {
  const dir = mkdtempSync(join(tmpdir(), "arena-store-"));
  const file = join(dir, "state.json");
  try {
    const store = createStore(file, { log: silent });
    store.state.rooms.r_1 = { id: "r_1", phase: "resolved", claimCode: "ABCD-2345" };
    store.state.claims.c_1 = { id: "c_1", status: "paid" };
    store.flush();

    const reloaded = createStore(file, { log: silent });
    assert.equal(reloaded.state.rooms.r_1.claimCode, "ABCD-2345");
    assert.equal(reloaded.state.claims.c_1.status, "paid");
    assert.deepEqual(reloaded.state.payments, {});
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the first run has empty collections", () => {
  const dir = mkdtempSync(join(tmpdir(), "arena-store-"));
  try {
    const store = createStore(join(dir, "missing.json"), { log: silent });
    assert.deepEqual(store.state, { rooms: {}, claims: {}, payments: {}, tables: {}, sessions: {} });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a corrupted file does not stop the app", () => {
  const dir = mkdtempSync(join(tmpdir(), "arena-store-"));
  const file = join(dir, "state.json");
  try {
    writeFileSync(file, "{not json");
    const store = createStore(file, { log: silent });
    assert.deepEqual(store.state.rooms, {});
    store.state.rooms.r_2 = { id: "r_2" };
    store.flush();
    assert.match(readFileSync(file, "utf8"), /r_2/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
