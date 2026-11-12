import assert from "node:assert/strict";
import test from "node:test";
import {
  applyAction,
  applyTimeout,
  bestHand,
  blindsFor,
  compareScores,
  freshDeck,
  legalActions,
  score5,
  startHand,
} from "../poker/engine.mjs";

// startHand pops from the end: big blind, button, big blind, button, then
// flop, turn and river. Hand 1 has seat a on the button.
function rigged({ button, big, board }) {
  const order = [big[0], button[0], big[1], button[1], ...board];
  const rest = freshDeck().filter((card) => !order.includes(card));
  return [...rest, ...order.reverse()];
}

function table({ stacks = { a: 1000, b: 1000 }, decks = [], clock = { t: 0 } } = {}) {
  const queue = decks.slice();
  const t = {
    phase: "playing",
    stacks: { ...stacks },
    handNumber: 0,
    button: "a",
    hand: null,
    lastHand: null,
  };
  const ctx = {
    now: () => clock.t,
    newDeck: () => (queue.length ? queue.shift() : freshDeck()),
    actionSeconds: 30,
    handsPerLevel: 6,
    startingChips: 1000,
  };
  return { t, ctx, clock };
}

test("hand categories rank in poker order", () => {
  const hands = [
    ["As", "Ks", "Qs", "Js", "Ts"],
    ["9h", "9d", "9s", "9c", "2d"],
    ["8h", "8d", "8s", "3c", "3d"],
    ["2h", "7h", "9h", "Jh", "Kh"],
    ["5c", "6d", "7h", "8s", "9c"],
    ["Qh", "Qd", "Qs", "4c", "2d"],
    ["Jh", "Jd", "4s", "4c", "2d"],
    ["Th", "Td", "6s", "4c", "2d"],
    ["Ah", "Jd", "8s", "4c", "2d"],
  ];
  const scores = hands.map(score5);
  for (let i = 0; i < scores.length - 1; i += 1) {
    assert.ok(compareScores(scores[i], scores[i + 1]) > 0, `${hands[i]} should beat ${hands[i + 1]}`);
  }
});

test("the wheel is a five-high straight", () => {
  assert.deepEqual(score5(["Ah", "2d", "3s", "4c", "5d"]), [4, 5]);
  assert.ok(compareScores(score5(["2h", "3d", "4s", "5c", "6d"]), score5(["Ah", "2d", "3s", "4c", "5d"])) > 0);
});

test("kickers break a tie and equal hands split", () => {
  const board = ["Kh", "Kd", "7s", "4c", "2d"];
  const aceKicker = bestHand(["Ac", "9h", ...board]);
  const queenKicker = bestHand(["Qc", "9d", ...board]);
  assert.ok(compareScores(aceKicker.score, queenKicker.score) > 0);
  assert.equal(aceKicker.name, "Pair");

  const playsBoard = ["As", "Ks", "Qs", "Js", "Ts"];
  assert.equal(bestHand(["2c", "3d", ...playsBoard]).name, "Royal flush");
  assert.equal(
    compareScores(bestHand(["2c", "3d", ...playsBoard]).score, bestHand(["4c", "5d", ...playsBoard]).score),
    0,
  );
});

test("blinds rise every level and scale with the stack", () => {
  const opts = { handsPerLevel: 6, startingChips: 1000 };
  assert.deepEqual(blindsFor(1, opts), { level: 1, small: 10, big: 20 });
  assert.deepEqual(blindsFor(7, opts), { level: 2, small: 15, big: 30 });
  assert.deepEqual(blindsFor(1, { handsPerLevel: 6, startingChips: 500 }), { level: 1, small: 5, big: 10 });
  assert.equal(blindsFor(10_000, opts).big, 1000);
});

test("the button posts the small blind and acts first preflop", () => {
  const { t, ctx } = table();
  startHand(t, ctx);
  assert.equal(t.hand.button, "a");
  assert.deepEqual(t.hand.bets, { a: 10, b: 20 });
  assert.deepEqual(t.stacks, { a: 990, b: 980 });
  assert.equal(t.hand.toAct, "a");
  assert.equal(t.hand.hole.a.length, 2);
  const legal = legalActions(t, "a");
  assert.equal(legal.toCall, 10);
  assert.equal(legal.check, false);
  assert.deepEqual(legal.raise, { min: 40, max: 1000, isBet: false });
  assert.equal(legalActions(t, "b"), null);
});

test("a fold preflop gives the blinds to the big blind and deals the next hand", () => {
  const { t, ctx } = table();
  startHand(t, ctx);
  const result = applyAction(t, "a", { action: "fold" }, ctx);
  assert.ok(result.ok && result.handOver);
  assert.equal(t.lastHand.result.reason, "fold");
  assert.deepEqual(t.lastHand.result.winners, ["b"]);
  assert.equal(t.lastHand.hole, null);
  // Hand 2: b has the button and posts the small blind.
  assert.equal(t.hand.number, 2);
  assert.equal(t.hand.button, "b");
  assert.deepEqual(t.stacks, { a: 990 - 20, b: 1010 - 10 });
});

test("the big blind gets an option after a limp, then acts first after the flop", () => {
  const { t, ctx } = table();
  startHand(t, ctx);
  applyAction(t, "a", { action: "call" }, ctx);
  assert.equal(t.hand.toAct, "b");
  assert.equal(t.hand.street, "preflop");
  applyAction(t, "b", { action: "check" }, ctx);
  assert.equal(t.hand.street, "flop");
  assert.equal(t.hand.board.length, 3);
  assert.equal(t.hand.toAct, "b");
  assert.deepEqual(t.hand.bets, { a: 0, b: 0 });
});

test("a raise reopens the action and sets the minimum re-raise", () => {
  const { t, ctx } = table();
  startHand(t, ctx);
  applyAction(t, "a", { action: "raise", amount: 60 }, ctx);
  assert.equal(t.hand.toAct, "b");
  assert.deepEqual(legalActions(t, "b").raise, { min: 100, max: 1000, isBet: false });
  const bad = applyAction(t, "b", { action: "raise", amount: 80 }, ctx);
  assert.equal(bad.ok, false);
  assert.equal(bad.status, 400);
  applyAction(t, "b", { action: "raise", amount: 100 }, ctx);
  assert.equal(t.hand.toAct, "a");
  applyAction(t, "a", { action: "call" }, ctx);
  assert.equal(t.hand.street, "flop");
  assert.equal(t.hand.contributed.a + t.hand.contributed.b, 200);
});

test("a checked-down hand goes to showdown and the better hand takes the pot", () => {
  const deck = rigged({
    button: ["As", "Ad"],
    big: ["Kc", "Qh"],
    board: ["2c", "7d", "9s", "Jh", "3c"],
  });
  const { t, ctx } = table({ decks: [deck] });
  startHand(t, ctx);
  applyAction(t, "a", { action: "call" }, ctx);
  applyAction(t, "b", { action: "check" }, ctx);
  for (let i = 0; i < 3; i += 1) {
    applyAction(t, "b", { action: "check" }, ctx);
    applyAction(t, "a", { action: "check" }, ctx);
  }
  const last = t.lastHand;
  assert.equal(last.result.reason, "showdown");
  assert.deepEqual(last.result.winners, ["a"]);
  assert.equal(last.result.pot, 40);
  assert.equal(last.result.hands.a.name, "Pair");
  assert.deepEqual(last.hole.b, ["Kc", "Qh"]);
  // a won 20 net, then posts the big blind in hand 2.
  assert.deepEqual(t.stacks, { a: 1020 - 20, b: 980 - 10 });
});

test("an all-in call runs out the board and the loser leaves the table", () => {
  const deck = rigged({
    button: ["As", "Ad"],
    big: ["7c", "2h"],
    board: ["Ks", "9d", "4c", "Jh", "3s"],
  });
  const { t, ctx } = table({ decks: [deck] });
  startHand(t, ctx);
  applyAction(t, "a", { action: "allin" }, ctx);
  const result = applyAction(t, "b", { action: "call" }, ctx);
  assert.ok(result.tableOver);
  assert.equal(t.phase, "resolved");
  assert.equal(t.winnerSeat, "a");
  assert.deepEqual(t.stacks, { a: 2000, b: 0 });
  assert.equal(t.lastHand.board.length, 5);
  assert.equal(t.hand, null);
});

test("an uncalled part of a blind returns to the bigger stack", () => {
  const deck = rigged({
    button: ["7c", "2h"],
    big: ["As", "Ad"],
    board: ["Ks", "9d", "4c", "Jh", "3s"],
  });
  const { t, ctx } = table({ stacks: { a: 5, b: 1000 }, decks: [deck] });
  const result = startHand(t, ctx);
  assert.ok(result.tableOver);
  assert.equal(t.lastHand.result.pot, 10);
  assert.deepEqual(t.stacks, { a: 0, b: 1005 });
});

test("a raise is capped at what the shorter stack can call", () => {
  const deck = rigged({
    button: ["7c", "2h"],
    big: ["As", "Ad"],
    board: ["Ks", "9d", "4c", "Jh", "3s"],
  });
  const { t, ctx } = table({ stacks: { a: 1000, b: 300 }, decks: [deck] });
  startHand(t, ctx);
  // a can only put b all-in: the raise is capped at b's stack.
  assert.equal(legalActions(t, "a").raise.max, 300);
  applyAction(t, "a", { action: "raise", amount: 300 }, ctx);
  applyAction(t, "b", { action: "call" }, ctx);
  assert.equal(t.lastHand.result.pot, 600);
  assert.deepEqual(t.lastHand.result.winners, ["b"]);
  // b doubled to 600; a keeps the 700 that was never at risk, then blinds post.
  assert.equal(t.stacks.a + t.stacks.b + t.hand.contributed.a + t.hand.contributed.b, 1300);
});

test("a tie splits the pot and the odd chip goes to the big blind", () => {
  const deck = rigged({
    button: ["2c", "3d"],
    big: ["4c", "5d"],
    board: ["As", "Ks", "Qs", "Js", "Ts"],
  });
  const { t, ctx } = table({ decks: [deck] });
  startHand(t, ctx);
  applyAction(t, "a", { action: "call" }, ctx);
  applyAction(t, "b", { action: "check" }, ctx);
  for (let i = 0; i < 3; i += 1) {
    applyAction(t, "b", { action: "check" }, ctx);
    applyAction(t, "a", { action: "check" }, ctx);
  }
  assert.deepEqual(t.lastHand.result.won, { a: 20, b: 20 });
});

test("the clock checks for a player who can check and folds one who cannot", () => {
  const { t, ctx, clock } = table();
  startHand(t, ctx);
  assert.equal(applyTimeout(t, ctx), null);
  clock.t = 31_000;
  applyTimeout(t, ctx);
  assert.equal(t.lastHand.result.reason, "fold");
  assert.equal(t.lastHand.log.at(-1).timedOut, true);

  // Hand 2: b is the button. b limps, a has the option and times out: check.
  applyAction(t, "b", { action: "call" }, ctx);
  clock.t = 100_000;
  applyTimeout(t, ctx);
  assert.equal(t.hand.street, "flop");
});

test("only the player to act may act", () => {
  const { t, ctx } = table();
  startHand(t, ctx);
  const res = applyAction(t, "b", { action: "check" }, ctx);
  assert.equal(res.ok, false);
  assert.equal(res.status, 409);
  const check = applyAction(t, "a", { action: "check" }, ctx);
  assert.equal(check.status, 400);
});
