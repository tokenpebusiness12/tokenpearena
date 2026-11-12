import { randomInt } from "node:crypto";

export const RANKS = "23456789TJQKA";
export const SUITS = "shdc";
export const SEATS = ["a", "b"];

export const HAND_NAMES = [
  "High card",
  "Pair",
  "Two pair",
  "Three of a kind",
  "Straight",
  "Flush",
  "Full house",
  "Four of a kind",
  "Straight flush",
];

// Blinds for a 1,000-chip stack; other stacks scale them.
export const BLIND_LEVELS = [
  [10, 20],
  [15, 30],
  [20, 40],
  [30, 60],
  [50, 100],
  [75, 150],
  [100, 200],
  [150, 300],
  [200, 400],
  [300, 600],
  [500, 1000],
];

export const other = (seat) => (seat === "a" ? "b" : "a");

export function freshDeck(random = randomInt) {
  const deck = [];
  for (const rank of RANKS) for (const suit of SUITS) deck.push(`${rank}${suit}`);
  for (let i = deck.length - 1; i > 0; i -= 1) {
    const j = random(i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

const rankValue = (card) => RANKS.indexOf(card[0]) + 2;

// A comparable score: hand category first, then the ranks that break ties.
export function score5(cards) {
  const values = cards.map(rankValue).sort((x, y) => y - x);
  const flush = cards.every((card) => card[1] === cards[0][1]);
  const unique = [...new Set(values)];

  let straightHigh = 0;
  if (unique.length === 5) {
    if (values[0] - values[4] === 4) straightHigh = values[0];
    else if (values.join() === "14,5,4,3,2") straightHigh = 5;
  }

  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) || 0) + 1);
  const groups = [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((x, y) => y.count - x.count || y.value - x.value);
  const ranked = groups.map((group) => group.value);

  if (straightHigh && flush) return [8, straightHigh];
  if (groups[0].count === 4) return [7, ...ranked];
  if (groups[0].count === 3 && groups[1].count === 2) return [6, ...ranked];
  if (flush) return [5, ...values];
  if (straightHigh) return [4, straightHigh];
  if (groups[0].count === 3) return [3, ...ranked];
  if (groups[0].count === 2 && groups[1].count === 2) return [2, ...ranked];
  if (groups[0].count === 2) return [1, ...ranked];
  return [0, ...values];
}

export function compareScores(x, y) {
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const diff = (x[i] ?? 0) - (y[i] ?? 0);
    if (diff) return diff;
  }
  return 0;
}

export function bestHand(cards) {
  let best = null;
  const n = cards.length;
  for (let a = 0; a < n; a += 1)
    for (let b = a + 1; b < n; b += 1)
      for (let c = b + 1; c < n; c += 1)
        for (let d = c + 1; d < n; d += 1)
          for (let e = d + 1; e < n; e += 1) {
            const five = [cards[a], cards[b], cards[c], cards[d], cards[e]];
            const score = score5(five);
            if (!best || compareScores(score, best.score) > 0) best = { score, cards: five };
          }
  const royal = best.score[0] === 8 && best.score[1] === 14;
  return { ...best, name: royal ? "Royal flush" : HAND_NAMES[best.score[0]] };
}

export function blindsFor(handNumber, { handsPerLevel, startingChips }) {
  const level = Math.min(Math.floor((handNumber - 1) / handsPerLevel), BLIND_LEVELS.length - 1);
  const scale = startingChips / 1000;
  const [small, big] = BLIND_LEVELS[level].map((chips) => Math.max(1, Math.round(chips * scale)));
  return { level: level + 1, small, big };
}

function post(table, seat, amount) {
  const hand = table.hand;
  const paid = Math.min(amount, table.stacks[seat]);
  table.stacks[seat] -= paid;
  hand.bets[seat] += paid;
  hand.contributed[seat] += paid;
  return paid;
}

const allIn = (table, seat) => table.stacks[seat] === 0;

// Heads-up: the button posts the small blind and acts first before the flop;
// the big blind acts first after it.
export function startHand(table, ctx) {
  const number = (table.handNumber || 0) + 1;
  table.handNumber = number;
  table.button = number === 1 ? table.button || "a" : other(table.button);
  const blinds = blindsFor(number, ctx);
  const deck = ctx.newDeck();
  const button = table.button;

  table.hand = {
    number,
    button,
    level: blinds.level,
    smallBlind: blinds.small,
    bigBlind: blinds.big,
    deck,
    hole: { a: [], b: [] },
    board: [],
    street: "preflop",
    bets: { a: 0, b: 0 },
    contributed: { a: 0, b: 0 },
    currentBet: 0,
    minRaise: blinds.big,
    acted: { a: false, b: false },
    toAct: button,
    deadline: null,
    folded: null,
    log: [],
  };

  for (let i = 0; i < 2; i += 1) {
    for (const seat of [other(button), button]) table.hand.hole[seat].push(deck.pop());
  }
  post(table, button, blinds.small);
  post(table, other(button), blinds.big);
  table.hand.currentBet = Math.max(table.hand.bets.a, table.hand.bets.b);
  table.hand.log.push({ seat: button, action: "small blind", amount: table.hand.bets[button], street: "preflop" });
  table.hand.log.push({
    seat: other(button),
    action: "big blind",
    amount: table.hand.bets[other(button)],
    street: "preflop",
  });
  return advance(table, ctx);
}

export function legalActions(table, seat) {
  const hand = table.hand;
  if (!hand || hand.toAct !== seat || table.phase !== "playing") return null;
  const opp = other(seat);
  const stack = table.stacks[seat];
  const toCall = Math.max(0, hand.currentBet - hand.bets[seat]);
  const maxTo = Math.min(hand.bets[seat] + stack, hand.bets[opp] + table.stacks[opp]);
  const canRaise = table.stacks[opp] > 0 && stack > toCall && maxTo > hand.currentBet;
  const minTo = hand.currentBet + hand.minRaise;
  return {
    toCall: Math.min(toCall, stack),
    check: toCall === 0,
    call: toCall > 0,
    fold: true,
    raise: canRaise ? { min: Math.min(minTo, maxTo), max: maxTo, isBet: hand.currentBet === 0 } : null,
  };
}

export function applyAction(table, seat, { action, amount }, ctx) {
  const hand = table.hand;
  if (table.phase !== "playing" || !hand) {
    return { ok: false, status: 409, error: "No hand is in progress." };
  }
  if (!SEATS.includes(seat)) return { ok: false, status: 403, error: "You are not seated at this table." };
  if (hand.toAct !== seat) return { ok: false, status: 409, error: "It is not your turn." };

  const legal = legalActions(table, seat);
  const opp = other(seat);
  const street = hand.street;
  let logged;

  if (action === "allin") {
    if (legal.raise) {
      action = "raise";
      amount = legal.raise.max;
    } else {
      action = legal.call ? "call" : "check";
    }
  }

  if (action === "fold") {
    hand.folded = seat;
    logged = { seat, action: "fold", amount: 0, street };
  } else if (action === "check") {
    if (!legal.check) return { ok: false, status: 400, error: "You cannot check; there is a bet to call." };
    logged = { seat, action: "check", amount: 0, street };
  } else if (action === "call") {
    if (!legal.call) return { ok: false, status: 400, error: "There is nothing to call." };
    const paid = post(table, seat, legal.toCall);
    logged = { seat, action: allIn(table, seat) ? "call all-in" : "call", amount: paid, street };
  } else if (action === "raise" || action === "bet") {
    if (!legal.raise) return { ok: false, status: 400, error: "You cannot raise right now." };
    const to = Math.floor(Number(amount));
    if (!Number.isFinite(to) || to < legal.raise.min || to > legal.raise.max) {
      return {
        ok: false,
        status: 400,
        error: `Raise to between ${legal.raise.min} and ${legal.raise.max} chips.`,
      };
    }
    const size = to - hand.currentBet;
    if (size >= hand.minRaise) hand.minRaise = size;
    post(table, seat, to - hand.bets[seat]);
    hand.currentBet = to;
    hand.acted[opp] = false;
    const verb = legal.raise.isBet ? "bet" : "raise to";
    logged = { seat, action: allIn(table, seat) ? `${verb} all-in` : verb, amount: to, street };
  } else {
    return { ok: false, status: 400, error: "Choose fold, check, call or raise." };
  }

  hand.acted[seat] = true;
  hand.log.push(logged);
  return advance(table, ctx);
}

// A player who lets the clock run out checks when they can and folds when
// they cannot.
export function applyTimeout(table, ctx) {
  const hand = table.hand;
  if (table.phase !== "playing" || !hand?.deadline || ctx.now() < hand.deadline) return null;
  const seat = hand.toAct;
  const legal = legalActions(table, seat);
  const result = applyAction(table, seat, { action: legal?.check ? "check" : "fold" }, ctx);
  const log = table.lastHand?.number === hand.number ? table.lastHand.log : hand.log;
  const last = log.findLast((row) => row.seat === seat);
  if (last) last.timedOut = true;
  return result;
}

function needsAction(table, seat) {
  const hand = table.hand;
  if (allIn(table, seat)) return false;
  if (allIn(table, other(seat)) && hand.bets[seat] >= hand.currentBet) return false;
  return !hand.acted[seat] || hand.bets[seat] < hand.currentBet;
}

function dealStreet(hand) {
  if (hand.street === "preflop") {
    hand.board.push(hand.deck.pop(), hand.deck.pop(), hand.deck.pop());
    hand.street = "flop";
  } else if (hand.street === "flop") {
    hand.board.push(hand.deck.pop());
    hand.street = "turn";
  } else if (hand.street === "turn") {
    hand.board.push(hand.deck.pop());
    hand.street = "river";
  }
}

function advance(table, ctx) {
  const hand = table.hand;
  if (hand.folded) return endHand(table, ctx);

  const waiting = SEATS.filter((seat) => needsAction(table, seat));
  if (waiting.length) {
    if (waiting.length === 1) hand.toAct = waiting[0];
    hand.deadline = ctx.now() + ctx.actionSeconds * 1000;
    return { ok: true };
  }

  hand.bets = { a: 0, b: 0 };
  hand.currentBet = 0;
  hand.minRaise = hand.bigBlind;
  hand.acted = { a: false, b: false };

  if (hand.street === "river") return endHand(table, ctx);
  if (SEATS.some((seat) => allIn(table, seat))) {
    while (hand.street !== "river") dealStreet(hand);
    return endHand(table, ctx);
  }

  dealStreet(hand);
  hand.toAct = other(hand.button);
  return advance(table, ctx);
}

function endHand(table, ctx) {
  const hand = table.hand;
  const { a: inA, b: inB } = hand.contributed;
  let result;

  if (hand.folded) {
    const winner = other(hand.folded);
    table.stacks[winner] += inA + inB;
    result = { reason: "fold", winners: [winner], pot: inA + inB, won: { [winner]: inA + inB } };
  } else {
    const matched = Math.min(inA, inB);
    if (inA > matched) table.stacks.a += inA - matched;
    if (inB > matched) table.stacks.b += inB - matched;
    const pot = matched * 2;

    const hands = {};
    for (const seat of SEATS) {
      const best = bestHand([...hand.hole[seat], ...hand.board]);
      hands[seat] = { name: best.name, cards: best.cards, score: best.score };
    }
    const cmp = compareScores(hands.a.score, hands.b.score);
    let won;
    if (cmp > 0) won = { a: pot };
    else if (cmp < 0) won = { b: pot };
    else {
      const half = Math.floor(pot / 2);
      const odd = pot - half * 2;
      const bigBlind = other(hand.button);
      won = { [hand.button]: half, [bigBlind]: half + odd };
    }
    for (const [seat, chips] of Object.entries(won)) table.stacks[seat] += chips;
    for (const seat of SEATS) delete hands[seat].score;
    result = { reason: "showdown", winners: Object.keys(won), pot, won, hands };
  }

  table.lastHand = {
    number: hand.number,
    button: hand.button,
    board: hand.board.slice(),
    hole: hand.folded ? null : { a: hand.hole.a.slice(), b: hand.hole.b.slice() },
    log: hand.log.slice(),
    result,
    endedAt: new Date(ctx.now()).toISOString(),
  };
  table.hand = null;

  const broke = SEATS.find((seat) => table.stacks[seat] === 0);
  if (broke) {
    table.phase = "resolved";
    table.winnerSeat = other(broke);
    table.loserSeat = broke;
    return { ok: true, handOver: true, tableOver: true, winnerSeat: table.winnerSeat };
  }

  // A short stack can be all-in from the blinds alone, so the next hand may
  // finish the table before anyone acts.
  const next = startHand(table, ctx);
  return { ok: true, handOver: true, tableOver: Boolean(next.tableOver), winnerSeat: next.winnerSeat };
}
