import assert from "node:assert/strict";
import test from "node:test";
import { newSeed, sha256 } from "../lib/fair.mjs";
import {
  activeView,
  cashOutRound,
  minePositions,
  multiplier,
  revealTile,
  startRound,
  TILES,
} from "../mines/engine.mjs";

const seed = { serverSeed: "a".repeat(64), serverSeedHash: sha256("a".repeat(64)), clientSeed: "player" };

function session(balanceCents = 500, capCents = 2500) {
  const s = { phase: "playing", balanceCents, nonce: 0, seed, active: null, history: [] };
  const credit = (cents) => {
    const credited = Math.min(cents, Math.max(0, capCents - s.balanceCents));
    s.balanceCents += credited;
    return credited;
  };
  return { s, credit };
}

function safeTiles(round) {
  return Array.from({ length: TILES }, (_, i) => i).filter((i) => !round.mineTiles.includes(i));
}

test("mine positions are deterministic, distinct and on the board", () => {
  const first = minePositions(seed, 1, 5);
  assert.deepEqual(first, minePositions(seed, 1, 5));
  assert.notDeepEqual(first, minePositions(seed, 2, 5));
  assert.equal(new Set(first).size, 5);
  assert.ok(first.every((tile) => tile >= 0 && tile < TILES));
  assert.equal(minePositions(seed, 3, 24).length, 24);
});

test("a fresh seed commits to its hash", () => {
  const fresh = newSeed("my seed!");
  assert.equal(fresh.serverSeedHash, sha256(fresh.serverSeed));
  assert.equal(fresh.clientSeed, "myseed");
});

test("the multiplier is the fair odds less the house edge", () => {
  assert.equal(multiplier(1, 1, 100), 0.99 * (25 / 24));
  assert.ok(Math.abs(multiplier(3, 2, 100) - 0.99 * (25 / 22) * (24 / 21)) < 1e-12);
  assert.equal(multiplier(24, 1, 100), 0.99 * 25);
});

test("a round takes the bet up front and hides the mines", () => {
  const { s } = session();
  assert.ok(startRound(s, { betCents: 100, mines: 3 }).ok);
  assert.equal(s.balanceCents, 400);
  const view = activeView(s.active, 100);
  assert.equal(view.mineTiles, undefined);
  assert.equal(view.multiplier, 0);
  assert.equal(startRound(s, { betCents: 100, mines: 3 }).status, 409);
});

test("bets and mine counts are validated", () => {
  const { s } = session(100);
  assert.equal(startRound(s, { betCents: 101, mines: 3 }).status, 400);
  assert.equal(startRound(s, { betCents: 0, mines: 3 }).status, 400);
  assert.equal(startRound(s, { betCents: 10, mines: 0 }).status, 400);
  assert.equal(startRound(s, { betCents: 10, mines: 25 }).status, 400);
});

test("hitting a mine loses the bet and ends the round", () => {
  const { s, credit } = session();
  startRound(s, { betCents: 100, mines: 3 });
  const mine = s.active.mineTiles[0];
  const res = revealTile(s, mine, { edgeBps: 100, credit });
  assert.ok(res.hit);
  assert.equal(s.active, null);
  assert.equal(s.balanceCents, 400);
  assert.equal(s.history[0].winCents, 0);
  assert.equal(s.history[0].hit, mine);
});

test("cashing out pays the bet times the multiplier", () => {
  const { s, credit } = session();
  startRound(s, { betCents: 100, mines: 3 });
  const [first, second] = safeTiles(s.active);
  assert.equal(cashOutRound(s, { edgeBps: 100, credit }).status, 409);
  revealTile(s, first, { edgeBps: 100, credit });
  revealTile(s, second, { edgeBps: 100, credit });
  assert.equal(revealTile(s, second, { edgeBps: 100, credit }).status, 409);
  const res = cashOutRound(s, { edgeBps: 100, credit });
  const expected = Math.floor(100 * 0.99 * (25 / 22) * (24 / 21));
  assert.equal(res.winCents, expected);
  assert.equal(s.balanceCents, 400 + expected);
  assert.equal(s.history[0].multiplier, 1.28);
});

test("opening every safe tile cashes out by itself", () => {
  const { s, credit } = session();
  startRound(s, { betCents: 10, mines: 24 });
  const [only] = safeTiles(s.active);
  const res = revealTile(s, only, { edgeBps: 100, credit });
  assert.ok(res.cashedOut);
  assert.equal(res.winCents, 247);
  assert.equal(s.active, null);
});

test("winnings above the session cap are not credited", () => {
  const { s, credit } = session(500, 600);
  startRound(s, { betCents: 100, mines: 24 });
  const [only] = safeTiles(s.active);
  const res = revealTile(s, only, { edgeBps: 100, credit });
  assert.equal(res.winCents, 200);
  assert.equal(s.balanceCents, 600);
  assert.equal(s.history[0].capped, true);
});
