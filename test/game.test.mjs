import assert from "node:assert/strict";
import test from "node:test";
import { applyPicks, potCentsFor, resolvePicks, roomView } from "../lib/game.mjs";

test("resolvePicks covers every pair", () => {
  const cases = [
    ["rock", "scissors", "a"],
    ["paper", "rock", "a"],
    ["scissors", "paper", "a"],
    ["scissors", "rock", "b"],
    ["rock", "paper", "b"],
    ["paper", "scissors", "b"],
    ["rock", "rock", "draw"],
    ["paper", "paper", "draw"],
    ["scissors", "scissors", "draw"],
  ];
  for (const [a, b, expected] of cases) {
    assert.equal(resolvePicks(a, b), expected, `${a} vs ${b}`);
  }
});

test("resolvePicks rejects unknown moves", () => {
  assert.throws(() => resolvePicks("lizard", "rock"));
  assert.throws(() => resolvePicks("rock", "spock"));
});

function makeRoom(overrides = {}) {
  return {
    id: "r_test",
    joinCode: "ABC123",
    entryFeeUsd: "1.00",
    phase: "playing",
    players: {
      a: { seat: "a", name: "Ada", paymentId: "p1", paid: true },
      b: { seat: "b", name: "Grace", paymentId: "p2", paid: true },
    },
    picks: { a: null, b: null },
    round: 1,
    reveal: null,
    winnerSeat: null,
    loserSeat: null,
    potCents: null,
    potUsd: null,
    claimCode: null,
    claimCodeHash: null,
    claimed: false,
    claimId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    resolvedAt: null,
    codeExpiresAt: null,
    ...overrides,
  };
}

test("pot sums what the merchant actually received", () => {
  const room = makeRoom();
  const payments = {
    p1: { id: "p1", status: "paid", merchantNetUsd: "0.97" },
    p2: { id: "p2", status: "paid", merchantNetUsd: "0.97" },
  };
  assert.equal(potCentsFor(room, payments), 194);
});

test("pot falls back to the entry fee when the API omits the net", () => {
  const room = makeRoom();
  const payments = {
    p1: { id: "p1", status: "paid" },
    p2: { id: "p2", status: "paid", buyerTotalUsd: "1.25" },
  };
  assert.equal(potCentsFor(room, payments), 225);
});

test("doubles with a single seat are not a pot", () => {
  const room = makeRoom({ players: { a: { seat: "a", name: "Ada", paymentId: "p1", paid: true } } });
  assert.equal(potCentsFor(room, { p1: { status: "paid" } }), 0);
});

test("a draw replays the round and clears the picks", () => {
  const room = makeRoom();
  assert.deepEqual(applyPicks(room, "a", "rock"), { ok: true, resolved: false });
  const result = applyPicks(room, "b", "rock");
  assert.equal(result.draw, true);
  assert.equal(room.round, 2);
  assert.deepEqual(room.picks, { a: null, b: null });
  assert.equal(room.reveal.outcome, "draw");
});

test("a win reports the winning seat without mutating the pot", () => {
  const room = makeRoom();
  applyPicks(room, "a", "paper");
  const result = applyPicks(room, "b", "rock");
  assert.equal(result.resolved, true);
  assert.equal(result.outcome, "a");
  assert.equal(room.picks.a, "paper");
  assert.equal(room.potCents, null);
});

test("picks are refused before funding and after a duplicate", () => {
  const waiting = makeRoom({ phase: "awaiting_deposits" });
  assert.equal(applyPicks(waiting, "a", "rock").ok, false);

  const room = makeRoom();
  assert.equal(applyPicks(room, "a", "rock").ok, true);
  assert.equal(applyPicks(room, "a", "paper").status, 409);
});

test("a drawn winner stays hidden until the game resolves", () => {
  const room = makeRoom({ phase: "awaiting_deposits", winnerSeat: "a" });
  const payments = { p1: { status: "paid" }, p2: { status: "pending" } };

  const view = roomView({ room, payments, seat: "a" });
  assert.equal(view.room.winnerSeat, null);
  assert.equal(view.result, null);
});

test("the winning code is only visible to the winner", () => {
  const room = makeRoom({
    phase: "resolved",
    winnerSeat: "a",
    potCents: 200,
    potUsd: "2.00",
    claimCode: "ABCD-2345",
    claimCodeHash: "hash",
    codeExpiresAt: "2026-01-02T00:00:00.000Z",
  });
  const payments = { p1: { status: "paid" }, p2: { status: "paid" } };

  const winner = roomView({ room, payments, seat: "a" });
  assert.equal(winner.result.claimCode, "ABCD-2345");
  assert.equal(winner.result.youWon, true);

  const loser = roomView({ room, payments, seat: "b" });
  assert.equal(loser.result.claimCode, null);
  assert.equal(loser.result.youWon, false);

  const spectator = roomView({ room, payments, seat: null });
  assert.equal(spectator.result.claimCode, null);
  assert.equal(spectator.picks.yourPick, null);
});

test("a hidden pick is not leaked before both players move", () => {
  const room = makeRoom();
  applyPicks(room, "a", "scissors");
  const payments = { p1: { status: "paid" }, p2: { status: "paid" } };

  const other = roomView({ room, payments, seat: "b" });
  assert.equal(other.picks.yourPick, null);
  assert.equal(other.picks.opponentPicked, true);
  assert.equal(other.picks.reveal, null);
});
