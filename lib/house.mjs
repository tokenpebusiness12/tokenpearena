import { join } from "node:path";
import { newSeed } from "./fair.mjs";
import { centsToUsd, normalizeAmount, parseUsd } from "./money.mjs";

const HISTORY_LIMIT = 20;
const ENDED = new Set(["cashed_out", "busted"]);
const DEMO_USD = "10.00";
const MIN_DEPOSIT_CENTS = 1;
const MAX_DEPOSIT_CENTS = 100_000;

export function depositAmount(value, fallback, maxCents = MAX_DEPOSIT_CENTS) {
  const raw = value === undefined || value === null || String(value).trim() === "" ? fallback : value;
  const usd = normalizeAmount(raw);
  if (!usd) return null;
  const cents = parseUsd(usd);
  const cap = Math.min(MAX_DEPOSIT_CENTS, Math.max(MIN_DEPOSIT_CENTS, maxCents));
  if (cents < MIN_DEPOSIT_CENTS || cents > cap) return null;
  return usd;
}

// Serves a game's own folder: `/<game>` is its page and `/<game>/<file>` its
// listed assets.
export async function serveGamePage(shared, { game, publicDir, assets }, req, res, path) {
  if (req.method !== "GET") return false;
  if (path === `/${game}` || path === `/${game}/`) {
    if (await shared.sendFile(res, join(publicDir, "index.html"))) return true;
    shared.json(res, 404, { error: "Not found." });
    return true;
  }
  const prefix = `/${game}/`;
  if (path.startsWith(prefix) && assets.has(path.slice(prefix.length))) {
    if (await shared.sendFile(res, join(publicDir, path.slice(prefix.length)))) return true;
    shared.json(res, 404, { error: "Not found." });
    return true;
  }
  return false;
}

export function centsFromInput(value) {
  const cents = parseUsd(String(value ?? "").trim());
  return cents === null ? null : cents;
}

// A house session is a single player against the merchant: one buy-in through
// the hosted checkout becomes a balance, rounds move it up or down, and
// cashing out turns what is left into a one-time winning code.
export function createHouseGame(shared, { game, label, publicDir, assets, actions, activeView }) {
  const { config, settings, store, payments, json, readJson, tokenFrom, cleanName, nowIso } = shared;
  const sessions = store.state.sessions;
  const capCents = parseUsd(settings.houseMaxPayoutUsd);

  function find(id) {
    const session = sessions[id];
    return session && session.game === game ? session : null;
  }

  function credit(session) {
    return (cents) => {
      const room = Math.max(0, capCents - session.balanceCents);
      const credited = Math.min(cents, room);
      session.balanceCents += credited;
      return credited;
    };
  }

  function endIfBusted(session) {
    if (session.phase === "playing" && !session.active && session.balanceCents <= 0) {
      session.phase = "busted";
      session.endedAt = nowIso();
    }
  }

  async function refresh(session) {
    const payment = session.paymentId ? payments[session.paymentId] : null;
    if (!payment || session.phase !== "awaiting_deposit") return session;
    const before = payment.status;
    await shared.syncPayment(payment);
    if (payment.status === "paid") {
      const buyInCents = parseUsd(session.buyInUsd) ?? 0;
      session.depositCents = Math.min(shared.paymentCents(payment, buyInCents), capCents);
      session.balanceCents = session.depositCents;
      session.phase = "playing";
      session.startedAt = nowIso();
    }
    if (payment.status !== before || session.phase !== "awaiting_deposit") store.save();
    return session;
  }

  function view(session) {
    const payment = session.paymentId ? payments[session.paymentId] : null;
    const ended = ENDED.has(session.phase);
    return {
      session: {
        id: session.id,
        game: session.game,
        name: session.name,
        phase: session.phase,
        buyInUsd: session.buyInUsd,
        depositUsd: centsToUsd(session.depositCents || 0),
        balanceCents: session.balanceCents,
        balanceUsd: centsToUsd(session.balanceCents),
        maxPayoutUsd: settings.houseMaxPayoutUsd,
        demo: Boolean(session.demo),
        rounds: session.nonce,
        createdAt: session.createdAt,
        endedAt: session.endedAt || null,
        fairness: {
          serverSeedHash: session.seed.serverSeedHash,
          clientSeed: session.seed.clientSeed,
          serverSeed: ended ? session.seed.serverSeed : null,
        },
      },
      payment: payment
        ? {
            id: payment.id,
            status: payment.status,
            simulated: Boolean(payment.simulated),
            checkoutUrl: payment.checkoutUrl || null,
          }
        : null,
      active: activeView(session.active),
      history: session.history.slice(-HISTORY_LIMIT).reverse().map((entry) => ({
        ...entry,
        betUsd: centsToUsd(entry.betCents),
        winUsd: centsToUsd(entry.winCents),
      })),
      result:
        session.phase === "cashed_out"
          ? {
              potUsd: session.potUsd,
              demo: Boolean(session.demo),
              claimCode: session.demo ? null : session.claimCode,
              claimed: Boolean(session.claimed),
              codeExpiresAt: session.codeExpiresAt,
            }
          : null,
      demoMode: config.demoMode,
    };
  }

  async function authorized(req, res, url, id, body) {
    const session = find(id);
    if (!session) {
      json(res, 404, { error: "Session not found." });
      return null;
    }
    if (tokenFrom(req, url, body) !== session.token) {
      json(res, 403, { error: "This session belongs to another player." });
      return null;
    }
    await refresh(session);
    return session;
  }

  async function handle(req, res, url) {
    const path = url.pathname;
    if (await serveGamePage(shared, { game, publicDir, assets }, req, res, path)) return true;

    const reply = (status, payload) => {
      json(res, status, payload);
      return true;
    };

    const base = `/api/${game}/sessions`;
    if (req.method === "POST" && path === base) {
      const body = await readJson(req);
      const name = cleanName(body.name);
      if (!name) return reply(400, { error: "Give your player a name." });
      const demo = Boolean(body.demo);
      const capCents = Math.min(MAX_DEPOSIT_CENTS, parseUsd(settings.houseMaxPayoutUsd) || MAX_DEPOSIT_CENTS);
      const buyInUsd = demo ? DEMO_USD : depositAmount(body.buyInUsd, settings.houseBuyIns[0], capCents);
      if (!demo && !buyInUsd) {
        return reply(400, { error: `Enter a deposit from $0.01 to $${centsToUsd(capCents)}.` });
      }
      const prefixes = { mines: "m", plinko: "p", chicken: "c" };
      const id = shared.newId(prefixes[game] || "h");
      const token = shared.newToken();
      const demoCents = demo ? parseUsd(DEMO_USD) : 0;
      sessions[id] = {
        id,
        game,
        name,
        token,
        buyInUsd,
        demo,
        phase: demo ? "playing" : "awaiting_deposit",
        paymentId: null,
        attempt: 0,
        depositCents: demoCents,
        balanceCents: demoCents,
        startedAt: demo ? nowIso() : undefined,
        nonce: 0,
        seed: newSeed(body.clientSeed),
        active: null,
        history: [],
        claimCode: null,
        claimCodeHash: null,
        claimed: false,
        claimId: null,
        potCents: null,
        potUsd: null,
        createdAt: nowIso(),
      };
      store.save();
      return reply(201, { sessionId: id, playerToken: token });
    }

    const match = path.match(new RegExp(`^${base}/([^/]+)(?:/([a-z-]+))?$`));
    if (!match) return false;
    const id = decodeURIComponent(match[1]);
    const action = match[2] || null;

    if (req.method === "GET" && !action) {
      const session = await authorized(req, res, url, id);
      return session ? reply(200, view(session)) : true;
    }
    if (req.method !== "POST" || !action) return false;

    const body = await readJson(req);
    const session = await authorized(req, res, url, id, body);
    if (!session) return true;

    if (action === "deposit") {
      if (session.phase !== "awaiting_deposit") {
        return reply(409, { error: "This session is already funded." });
      }
      const current = session.paymentId ? payments[session.paymentId] : null;
      if (current && shared.OPEN_STATUSES.has(current.status)) {
        return reply(200, {
          paymentId: current.id,
          checkoutUrl: current.checkoutUrl,
          status: current.status,
          reused: true,
        });
      }
      session.attempt += 1;
      const result = await shared.createDeposit(req, {
        game,
        sourceId: session.id,
        amountUsd: session.buyInUsd,
        memo: `${label} buy-in — session ${session.id}`,
        returnPath: `${game === "mines" ? "/" : `/${game}`}?id=${session.id}`,
        idempotencyKey: `${session.id}-${session.attempt}`,
      });
      if (!result.ok) return reply(result.status, { error: result.error });
      session.paymentId = result.payment.id;
      store.save();
      return reply(201, {
        paymentId: result.payment.id,
        checkoutUrl: result.payment.checkoutUrl,
        status: result.payment.status,
      });
    }

    if (action === "demo-pay") {
      if (!config.demoMode) return reply(404, { error: "Demo payments are off." });
      if (session.phase !== "awaiting_deposit") {
        return reply(409, { error: "This session is already funded." });
      }
      const payment = shared.simulateDeposit({ game, sourceId: session.id, amountUsd: session.buyInUsd });
      session.paymentId = payment.id;
      await refresh(session);
      store.save();
      return reply(200, view(session));
    }

    if (action === "cashout") {
      if (session.phase !== "playing") return reply(409, { error: "This session is not open." });
      if (session.active) {
        return reply(409, { error: "Finish or cash out the current round first." });
      }
      if (session.demo) {
        session.endedAt = nowIso();
        session.potCents = Math.max(0, session.balanceCents);
        session.potUsd = centsToUsd(session.potCents);
        session.phase = session.balanceCents <= 0 ? "busted" : "cashed_out";
        store.save();
        return reply(200, view(session));
      }
      session.endedAt = nowIso();
      if (session.balanceCents <= 0) {
        session.phase = "busted";
      } else {
        session.phase = "cashed_out";
        shared.issueCode(session, session.balanceCents);
      }
      store.save();
      return reply(200, view(session));
    }

    const run = actions[action];
    if (!run) return false;
    const result = run(session, body, { credit: credit(session), settings });
    if (!result.ok) return reply(result.status, { error: result.error });
    endIfBusted(session);
    store.save();
    return reply(200, { ...view(session), outcome: result });
  }

  function summary() {
    const rows = Object.values(sessions)
      .filter((session) => session.game === game)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return {
      game,
      label,
      count: rows.length,
      recent: rows.slice(0, 15).map((session) => ({
        id: session.id,
        name: session.name,
        phase: session.phase,
        buyInUsd: session.buyInUsd,
        balanceUsd: centsToUsd(session.balanceCents),
        rounds: session.nonce,
        potUsd: session.potUsd,
        claimed: Boolean(session.claimed),
        createdAt: session.createdAt,
      })),
    };
  }

  return { handle, summary };
}
