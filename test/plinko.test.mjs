import assert from "node:assert/strict";
import test from "node:test";
import { drop, dropPath, PAYTABLE, returnToPlayer, RISKS, ROWS } from "../plinko/engine.mjs";

const seed = { serverSeed: "b".repeat(64), serverSeedHash: "", clientSeed: "player" };

function session(balanceCents = 500, capCents = 2500) {
  const s = { phase: "playing", balanceCents, nonce: 0, seed, active: null, history: [] };
  const credit = (cents) => {
    const credited = Math.min(cents, Math.max(0, capCents - s.balanceCents));
    s.balanceCents += credited;
    return credited;
  };
  return { s, credit };
}

test("every paytable has one slot per landing spot and is symmetric", () => {
  for (const rows of ROWS) {
    for (const risk of RISKS) {
      const table = PAYTABLE[rows][risk];
      assert.equal(table.length, rows + 1);
      assert.deepEqual(table, table.slice().reverse());
    }
  }
});

test("every paytable keeps a house edge of about one percent", () => {
  for (const rows of ROWS) {
    for (const risk of RISKS) {
      const rtp = returnToPlayer(rows, risk);
      assert.ok(rtp < 1, `${rows}/${risk} pays ${rtp}`);
      assert.ok(rtp > 0.985, `${rows}/${risk} pays ${rtp}`);
    }
  }
});

test("a drop path is deterministic and one bounce per row", () => {
  const path = dropPath(seed, 1, 16);
  assert.equal(path.length, 16);
  assert.deepEqual(path, dropPath(seed, 1, 16));
  assert.ok(path.every((bit) => bit === 0 || bit === 1));
});

test("a drop pays the slot multiplier in whole cents", () => {
  const { s, credit } = session();
  const res = drop(s, { betCents: 100, rows: 8, risk: "low", credit });
  assert.ok(res.ok);
  const { slot, path, multiplier } = res.drop;
  assert.equal(slot, path.reduce((sum, bit) => sum + bit, 0));
  assert.equal(multiplier, PAYTABLE[8].low[slot] / 100);
  assert.equal(res.drop.winCents, Math.floor((100 * PAYTABLE[8].low[slot]) / 100));
  assert.equal(s.balanceCents, 400 + res.drop.winCents);
  assert.equal(s.nonce, 1);
});

test("drops validate rows, risk and the bet", () => {
  const { s, credit } = session(100);
  assert.equal(drop(s, { betCents: 10, rows: 10, risk: "low", credit }).status, 400);
  assert.equal(drop(s, { betCents: 10, rows: 8, risk: "wild", credit }).status, 400);
  assert.equal(drop(s, { betCents: 101, rows: 8, risk: "low", credit }).status, 400);
  assert.equal(drop({ ...s, phase: "busted" }, { betCents: 1, rows: 8, risk: "low", credit }).status, 409);
});

test("a big win stops at the session cap", () => {
  const { s, credit } = session(500, 500);
  let capped = null;
  for (let i = 0; i < 100 && !capped; i += 1) {
    s.balanceCents = 500;
    const res = drop(s, { betCents: 100, rows: 8, risk: "low", credit });
    if (res.drop.capped) capped = res.drop;
  }
  assert.ok(capped, "expected one drop to win more than the cap allows");
  assert.equal(capped.winCents, 100);
  assert.equal(s.balanceCents, 500);
});
