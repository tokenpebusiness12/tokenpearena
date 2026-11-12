import { centsToUsd, parseUsd } from "./money.mjs";

export const MOVES = ["rock", "paper", "scissors"];
const BEATS = { rock: "scissors", paper: "rock", scissors: "paper" };

export const OPEN_STATUSES = new Set(["pending", "awaiting_payment", "processing"]);
export const TERMINAL_STATUSES = new Set(["paid", "failed", "cancelled", "expired"]);

export function resolvePicks(a, b) {
  if (!MOVES.includes(a) || !MOVES.includes(b)) throw new Error("invalid move");
  if (a === b) return "draw";
  return BEATS[a] === b ? "a" : "b";
}

// What the merchant actually received: merchantNetUsd, then buyerTotalUsd,
// then the configured entry fee. Keeps the pot honest if tax or fees exist.
export function paymentCents(payment, fallbackCents) {
  const net = parseUsd(payment?.merchantNetUsd);
  if (net !== null && net > 0) return net;
  const total = parseUsd(payment?.buyerTotalUsd);
  if (total !== null && total > 0) return total;
  return fallbackCents;
}

export function potCentsFor(room, payments) {
  const seats = ["a", "b"].filter((s) => room.players?.[s]);
  if (seats.length !== 2) return 0;
  const entryCents = parseUsd(room.entryFeeUsd) ?? 0;
  return seats.reduce((sum, seat) => {
    const payment = payments?.[room.players[seat].paymentId];
    return sum + paymentCents(payment, entryCents);
  }, 0);
}

// Mutates picks and returns whether the round resolved. The caller finalizes a
// win (pot, code) because that needs storage and code generation.
export function applyPicks(room, seat, move) {
  if (room.phase !== "playing") {
    return { ok: false, status: 409, error: "The game is not ready to play yet." };
  }
  if (!room.players?.[seat]) {
    return { ok: false, status: 403, error: "You are not seated in this room." };
  }
  if (!MOVES.includes(move)) {
    return { ok: false, status: 400, error: "Pick rock, paper or scissors." };
  }
  if (room.picks?.[seat]) {
    return { ok: false, status: 409, error: "You already picked this round." };
  }

  room.picks[seat] = move;
  if (!room.picks.a || !room.picks.b) return { ok: true, resolved: false };

  const outcome = resolvePicks(room.picks.a, room.picks.b);
  room.reveal = { round: room.round, a: room.picks.a, b: room.picks.b, outcome };

  if (outcome === "draw") {
    room.round += 1;
    room.picks = { a: null, b: null };
    return { ok: true, resolved: false, draw: true };
  }

  return { ok: true, resolved: true, outcome };
}

export function roomView({ room, payments, seat = null, demoMode = false }) {
  const seats = ["a", "b"].filter((s) => room.players?.[s]);
  const you = seat && room.players?.[seat] ? room.players[seat] : null;

  const paymentFor = (s) => {
    const id = room.players?.[s]?.paymentId;
    return id ? payments?.[id] : null;
  };
  const statusFor = (s) => {
    if (!room.players?.[s]) return "empty";
    if (room.players[s].paid) return "paid";
    return paymentFor(s)?.status || "pending";
  };

  const entryCents = parseUsd(room.entryFeeUsd) ?? 0;
  const funded = seats.filter((s) => room.players[s].paid).length;

  return {
    room: {
      id: room.id,
      joinCode: room.joinCode,
      phase: room.phase,
      entryFeeUsd: room.entryFeeUsd,
      round: room.round,
      seats: seats.length,
      winnerSeat: room.phase === "resolved" ? room.winnerSeat || null : null,
      createdAt: room.createdAt,
      resolvedAt: room.resolvedAt || null,
      codeExpiresAt: room.codeExpiresAt || null,
    },
    you: you
      ? {
          seat,
          name: you.name,
          paid: Boolean(you.paid),
          status: statusFor(seat),
          simulated: Boolean(paymentFor(seat)?.simulated),
          checkoutUrl: you.checkoutUrl || null,
          picked: Boolean(room.picks?.[seat]),
          isWinner: room.phase === "resolved" && room.winnerSeat === seat,
        }
      : null,
    players: seats.map((s) => ({
      seat: s,
      name: room.players[s].name,
      paid: Boolean(room.players[s].paid),
      status: statusFor(s),
      joinedAt: room.players[s].joinedAt,
      picked: Boolean(room.picks?.[s]),
    })),
    pot: {
      entryFeeUsd: room.entryFeeUsd,
      potUsd: room.phase === "resolved" ? room.potUsd : centsToUsd(entryCents * 2),
      funded,
      seats: seats.length,
    },
    picks: {
      yourPick: seat ? room.picks?.[seat] ?? null : null,
      opponentPicked: seat ? Boolean(room.picks?.[seat === "a" ? "b" : "a"]) : Boolean(room.picks?.a && room.picks?.b),
      reveal: room.reveal || null,
    },
    result:
      room.phase === "resolved"
        ? {
            winnerSeat: room.winnerSeat,
            youWon: seat ? room.winnerSeat === seat : false,
            claimCode: seat && room.winnerSeat === seat ? room.claimCode : null,
            claimed: Boolean(room.claimed),
            codeExpiresAt: room.codeExpiresAt,
          }
        : null,
    demoMode,
  };
}

export function claimView(claim) {
  return {
    id: claim.id,
    game: claim.game || "rps",
    roomId: claim.roomId,
    status: claim.status,
    payoutMode: claim.payoutMode,
    potUsd: claim.potUsd,
    amountRequestedUsd: claim.amountRequestedUsd || null,
    walletAddress: claim.walletAddress,
    destChainId: claim.destChainId || null,
    destAsset: claim.destAsset || null,
    destChain: claim.destChain || null,
    destSymbol: claim.destSymbol || null,
    withdrawalId: claim.withdrawalId || null,
    mode: claim.mode || null,
    flowId: claim.flowId || null,
    txHash: claim.txHash || null,
    simulated: Boolean(claim.simulated),
    error: claim.error || null,
    notes: claim.notes || null,
    createdAt: claim.createdAt,
    updatedAt: claim.updatedAt || null,
    paidAt: claim.paidAt || null,
  };
}
