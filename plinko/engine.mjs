import { fairFloats } from "../lib/fair.mjs";

export const ROWS = [8, 12, 16];
export const RISKS = ["low", "medium", "high"];

// Multipliers in hundredths, edge slot first. Every table returns about 99%
// to the player; test/plinko.test.mjs checks that.
export const PAYTABLE = {
  8: {
    low: [560, 210, 110, 100, 50, 100, 110, 210, 560],
    medium: [1300, 300, 130, 70, 40, 70, 130, 300, 1300],
    high: [2900, 400, 150, 30, 20, 30, 150, 400, 2900],
  },
  12: {
    low: [1000, 300, 160, 140, 110, 100, 50, 100, 110, 140, 160, 300, 1000],
    medium: [3300, 1100, 400, 200, 110, 60, 30, 60, 110, 200, 400, 1100, 3300],
    high: [17000, 2400, 810, 200, 70, 20, 20, 20, 70, 200, 810, 2400, 17000],
  },
  16: {
    low: [1600, 900, 200, 140, 140, 120, 110, 100, 50, 100, 110, 120, 140, 140, 200, 900, 1600],
    medium: [11000, 4100, 1000, 500, 300, 150, 100, 50, 30, 50, 100, 150, 300, 500, 1000, 4100, 11000],
    high: [100000, 13000, 2600, 900, 400, 200, 20, 20, 20, 20, 20, 200, 400, 900, 2600, 13000, 100000],
  },
};

function choose(n, k) {
  let out = 1;
  for (let i = 0; i < k; i += 1) out = (out * (n - i)) / (i + 1);
  return out;
}

export function returnToPlayer(rows, risk) {
  return PAYTABLE[rows][risk].reduce(
    (sum, x100, slot) => sum + (choose(rows, slot) / 2 ** rows) * (x100 / 100),
    0,
  );
}

// One float per row: below 0.5 bounces left, otherwise right. The slot is the
// number of right bounces.
export function dropPath(seed, nonce, rows) {
  return fairFloats(seed, nonce, rows).map((value) => (value < 0.5 ? 0 : 1));
}

export function drop(session, { betCents, rows, risk, credit }) {
  if (session.phase !== "playing") {
    return { ok: false, status: 409, error: "This session is not open for play." };
  }
  if (!ROWS.includes(rows)) return { ok: false, status: 400, error: "Choose 8, 12 or 16 rows." };
  if (!RISKS.includes(risk)) return { ok: false, status: 400, error: "Choose low, medium or high risk." };
  if (!Number.isInteger(betCents) || betCents < 1) {
    return { ok: false, status: 400, error: "Enter a bet of at least $0.01." };
  }
  if (betCents > session.balanceCents) {
    return { ok: false, status: 400, error: "That bet is more than your balance." };
  }

  session.nonce += 1;
  session.balanceCents -= betCents;
  const path = dropPath(session.seed, session.nonce, rows);
  const slot = path.reduce((sum, bit) => sum + bit, 0);
  const x100 = PAYTABLE[rows][risk][slot];
  const win = Math.floor((betCents * x100) / 100);
  const credited = credit(win);

  const entry = {
    nonce: session.nonce,
    betCents,
    winCents: credited,
    multiplier: x100 / 100,
    rows,
    risk,
    path,
    slot,
    capped: credited < win,
    at: new Date().toISOString(),
  };
  session.history.push(entry);
  return { ok: true, drop: entry };
}
