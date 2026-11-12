import { fairFloats } from "../lib/fair.mjs";

export const TILES = 25;
export const MIN_MINES = 1;
export const MAX_MINES = 24;

// A partial Fisher-Yates shuffle of the 25 tiles; the first `mines` entries
// are the mines. Deterministic from the session seed and the round nonce.
export function minePositions(seed, nonce, mines) {
  const floats = fairFloats(seed, nonce, mines);
  const tiles = Array.from({ length: TILES }, (_, i) => i);
  for (let i = 0; i < mines; i += 1) {
    const j = i + Math.floor(floats[i] * (TILES - i));
    [tiles[i], tiles[j]] = [tiles[j], tiles[i]];
  }
  return tiles.slice(0, mines).sort((a, b) => a - b);
}

// Fair odds of surviving `picks` safe reveals, less the house edge.
export function multiplier(mines, picks, edgeBps) {
  let value = 1 - edgeBps / 10_000;
  for (let i = 0; i < picks; i += 1) {
    value *= (TILES - i) / (TILES - mines - i);
  }
  return value;
}

export function winCents(betCents, mult) {
  return Math.floor(betCents * mult + 1e-6);
}

export function roundMultiplier(mult) {
  return Math.floor(mult * 100) / 100;
}

export function startRound(session, { betCents, mines }) {
  if (session.phase !== "playing") {
    return { ok: false, status: 409, error: "This session is not open for play." };
  }
  if (session.active) return { ok: false, status: 409, error: "Finish the current round first." };
  if (!Number.isInteger(mines) || mines < MIN_MINES || mines > MAX_MINES) {
    return { ok: false, status: 400, error: `Choose between ${MIN_MINES} and ${MAX_MINES} mines.` };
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
    mines,
    mineTiles: minePositions(session.seed, session.nonce, mines),
    revealed: [],
  };
  return { ok: true };
}

export function revealTile(session, tile, { edgeBps, credit }) {
  const round = session.active;
  if (!round) return { ok: false, status: 409, error: "Start a round first." };
  if (!Number.isInteger(tile) || tile < 0 || tile >= TILES) {
    return { ok: false, status: 400, error: "Pick a tile on the board." };
  }
  if (round.revealed.includes(tile)) {
    return { ok: false, status: 409, error: "That tile is already open." };
  }

  if (round.mineTiles.includes(tile)) {
    finishRound(session, { hit: tile, winCents: 0, mult: 0 });
    return { ok: true, hit: true };
  }

  round.revealed.push(tile);
  if (round.revealed.length === TILES - round.mines) {
    return { ok: true, hit: false, ...cashOutRound(session, { edgeBps, credit }) };
  }
  return { ok: true, hit: false };
}

export function cashOutRound(session, { edgeBps, credit }) {
  const round = session.active;
  if (!round) return { ok: false, status: 409, error: "There is no round to cash out." };
  if (!round.revealed.length) {
    return { ok: false, status: 409, error: "Open at least one tile before you cash out." };
  }
  const mult = multiplier(round.mines, round.revealed.length, edgeBps);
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
    mines: round.mines,
    revealed: round.revealed.slice(),
    mineTiles: round.mineTiles.slice(),
    hit,
    capped,
    at: new Date().toISOString(),
  });
  session.active = null;
}

// Mine positions stay on the server until the round ends.
export function activeView(round, edgeBps) {
  if (!round) return null;
  const picks = round.revealed.length;
  const current = picks ? multiplier(round.mines, picks, edgeBps) : 0;
  const next = picks < TILES - round.mines ? multiplier(round.mines, picks + 1, edgeBps) : null;
  return {
    nonce: round.nonce,
    betCents: round.betCents,
    mines: round.mines,
    revealed: round.revealed,
    multiplier: roundMultiplier(current),
    nextMultiplier: next === null ? null : roundMultiplier(next),
    cashOutCents: picks ? winCents(round.betCents, current) : 0,
  };
}
