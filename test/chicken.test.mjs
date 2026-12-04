import assert from "node:assert/strict";
import test from "node:test";
import {
  activeView,
  cashOutRound,
  crashChance,
  laneCrashes,
  LANES,
  multiplier,
  startRound,
  stepForward,
} from "../chicken/engine.mjs";
import { sha256 } from "../lib/fair.mjs";

const seed = { serverSeed: "b".repeat(64), serverSeedHash: sha256("b".repeat(64)), clientSeed: "player" };

function session(balanceCents = 1_000, capCents = 100_000) {
  const s = { phase: "playing", balanceCents, nonce: 0, seed, active: null, history: [] };
  const credit = (cents) => {
    const credited = Math.min(cents, Math.max(0, capCents - s.balanceCents));
    s.balanceCents += credited;
    return credited;
  };
  return { s, credit };
}

function nonceWhere(match) {
  for (let n = 1; n < 4000; n += 1) {
    if (match(laneCrashes(seed, n, crashChance("easy")))) return n;
  }
  throw new Error("no matching road");
}

test("lanes are a deterministic crash pattern", () => {
  const first = laneCrashes(seed, 1, 0.16);
  assert.deepEqual(first, laneCrashes(seed, 1, 0.16));
  assert.notDeepEqual(first, laneCrashes(seed, 2, 0.16));
  assert.equal(first.length, LANES);
  assert.ok(first.every((lane) => typeof lane === "boolean"));
});

test("the multiplier is the fair odds less the house edge", () => {
  assert.equal(multiplier(0.16, 1, 100), 0.99 / 0.84);
  assert.ok(Math.abs(multiplier(0.08, 2, 100) - 0.99 / 0.92 / 0.92) < 1e-12);
  assert.equal(multiplier(0.16, 0, 100), 0.99);
});

test("a round takes the bet up front and hides the cars", () => {
  const { s } = session();
  assert.ok(startRound(s, { betCents: 100, difficulty: "medium" }).ok);
  assert.equal(s.balanceCents, 900);
  const view = activeView(s.active, 100);
  assert.equal(view.crashes, undefined);
  assert.equal(view.step, 0);
  assert.equal(view.multiplier, 0);
  assert.equal(startRound(s, { betCents: 100, difficulty: "medium" }).status, 409);
});

test("bets and difficulties are validated", () => {
  const { s } = session(100);
  assert.equal(startRound(s, { betCents: 101, difficulty: "easy" }).status, 400);
  assert.equal(startRound(s, { betCents: 0, difficulty: "easy" }).status, 400);
  assert.equal(startRound(s, { betCents: 10, difficulty: "wild" }).status, 400);
});

test("stepping into a car loses the bet", () => {
  const { s, credit } = session();
  const nonce = nonceWhere((lanes) => lanes[0]);
  s.nonce = nonce - 1;
  startRound(s, { betCents: 100, difficulty: "easy" });
  const res = stepForward(s, { edgeBps: 100, credit });
  assert.ok(res.hit);
  assert.equal(s.active, null);
  assert.equal(s.balanceCents, 900);
  assert.equal(s.history[0].hit, 0);
  assert.equal(s.history[0].winCents, 0);
});

test("a safe step raises the lane and cashing out pays it", () => {
  const { s, credit } = session();
  const nonce = nonceWhere((lanes) => !lanes[0] && !lanes[1]);
  s.nonce = nonce - 1;
  startRound(s, { betCents: 100, difficulty: "easy" });
  assert.equal(stepForward(s, { edgeBps: 100, credit }).hit, false);
  assert.equal(s.active.step, 1);
  const view = activeView(s.active, 100);
  assert.ok(view.nextMultiplier > view.multiplier);
  const paid = cashOutRound(s, { edgeBps: 100, credit });
  assert.ok(paid.cashedOut);
  assert.equal(s.active, null);
  assert.equal(s.history[0].step, 1);
  assert.equal(s.history[0].winCents, paid.winCents);
  assert.ok(paid.winCents > 100);
});

test("cashing out before the first lane is refused", () => {
  const { s, credit } = session();
  startRound(s, { betCents: 100, difficulty: "easy" });
  assert.equal(cashOutRound(s, { edgeBps: 100, credit }).status, 409);
  assert.ok(s.active);
});

test("crossing every lane cashes out on the last step", () => {
  const { s, credit } = session();
  const nonce = nonceWhere((lanes) => lanes.every((lane) => !lane));
  s.nonce = nonce - 1;
  startRound(s, { betCents: 50, difficulty: "easy" });
  let last = null;
  for (let i = 0; i < LANES; i += 1) last = stepForward(s, { edgeBps: 100, credit });
  assert.ok(last.cashedOut);
  assert.equal(s.active, null);
  assert.equal(s.history[0].step, LANES);
  assert.equal(s.history[0].hit, null);
});
