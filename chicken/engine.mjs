import { fairFloats } from "../lib/fair.mjs";

export const LANES = 20;

// Chance a given lane has a car. Harder roads crash more often and pay more
// per safe step.
export const DIFFICULTIES = {
  easy: 0.08,
  medium: 0.16,
  hard: 0.28,
  expert: 0.45,
};

export function crashChance(difficulty) {
  return Object.prototype.hasOwnProperty.call(DIFFICULTIES, difficulty) ? DIFFICULTIES[difficulty] : null;
}

// One fair float per lane. The lane is a crash when the float falls under the
// difficulty's crash chance. Deterministic from the session seed and nonce.
export function laneCrashes(seed, nonce, chance) {
  return fairFloats(seed, nonce, LANES).map((n) => n < chance);
}

// Fair payout for surviving `steps` independent lanes, less the house edge.
export function multiplier(chance, steps, edgeBps) {
  const survive = 1 - chance;
  let value = 1 - edgeBps / 10_000;
  for (let i = 0; i < steps; i += 1) value /= survive;
  return value;
}

export function winCents(betCents, mult) {
  return Math.floor(betCents * mult + 1e-6);
}

export function roundMultiplier(mult) {
  return Math.floor(mult * 100) / 100;
}

export function startRound(session, { betCents, difficulty }) {
  if (session.phase !== "playing") {
    return { ok: false, status: 409, error: "This session is not open for play." };
  }
  if (session.active) return { ok: false, status: 409, error: "Finish the current round first." };
  const chance = crashChance(difficulty);
  if (chance === null) {
    return { ok: false, status: 400, error: "Choose easy, medium, hard, or expert." };
  }
  if (!Number.isInteger(betCents) || betCents < 1) {
    return { ok: false, status: 400, error: "Enter a bet of at least $0.01." };
  }
  if (betCents > session.balanceCents) {
    return { ok: false, status: 400, error: "That bet is more than your balance." };
  }

  session.nonce += 1;
  session.balanceCents -= betCents;
  session.active = {
    nonce: session.nonce,
    betCents,
    difficulty,
    chance,
    crashes: laneCrashes(session.seed, session.nonce, chance),
    step: 0,
  };
  return { ok: true };
}

export function stepForward(session, { edgeBps, credit }) {
  const round = session.active;
  if (!round) return { ok: false, status: 409, error: "Start a round first." };
  if (round.step >= LANES) return { ok: false, status: 409, error: "The chicken is already across." };

  if (round.crashes[round.step]) {
    const hit = round.step;
    finishRound(session, { hit, winCents: 0, mult: 0 });
    return { ok: true, hit: true };
  }

  round.step += 1;
  if (round.step === LANES) {
    return { ok: true, hit: false, ...cashOutRound(session, { edgeBps, credit }) };
  }
  return { ok: true, hit: false };
}

export function cashOutRound(session, { edgeBps, credit }) {
  const round = session.active;
  if (!round) return { ok: false, status: 409, error: "There is no round to cash out." };
  if (!round.step) {
    return { ok: false, status: 409, error: "Cross at least one lane before you cash out." };
  }
  const mult = multiplier(round.chance, round.step, edgeBps);
  const win = winCents(round.betCents, mult);
  const credited = credit(win);
  finishRound(session, { hit: null, winCents: credited, mult, capped: credited < win });
  return { ok: true, cashedOut: true, winCents: credited };
}

function finishRound(session, { hit, winCents: win, mult, capped = false }) {
  const round = session.active;
  session.history.push({
    nonce: round.nonce,
    betCents: round.betCents,
    winCents: win,
    multiplier: roundMultiplier(mult),
    difficulty: round.difficulty,
    lanes: LANES,
    step: round.step,
    crashes: round.crashes.slice(),
    hit,
    capped,
    at: new Date().toISOString(),
  });
  session.active = null;
}

// Crash lanes stay on the server until the round ends.
export function activeView(round, edgeBps) {
  if (!round) return null;
  const current = round.step ? multiplier(round.chance, round.step, edgeBps) : 0;
  const next = round.step < LANES ? multiplier(round.chance, round.step + 1, edgeBps) : null;
  return {
    nonce: round.nonce,
    betCents: round.betCents,
    difficulty: round.difficulty,
    lanes: LANES,
    step: round.step,
    multiplier: roundMultiplier(current),
    nextMultiplier: next === null ? null : roundMultiplier(next),
    cashOutCents: round.step ? winCents(round.betCents, current) : 0,
  };
}
