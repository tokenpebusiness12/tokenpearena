import { join } from "node:path";
import { centsToUsd, parseUsd } from "../lib/money.mjs";
import { depositAmount } from "../lib/house.mjs";
import { serveGamePage } from "../lib/house.mjs";
import { applyAction, applyTimeout, freshDeck, legalActions, SEATS, startHand } from "./engine.mjs";

const PAGES = { "/poker/table": "table.html" };
const ASSETS = new Set(["lobby.js", "table.js", "poker.css"]);

export function createPokerRoutes(shared, { publicDir, newDeck = () => freshDeck() }) {
  const { config, settings, store, payments, json, readJson, tokenFrom, cleanName, nowIso } = shared;
  const tables = store.state.tables;

  const ctx = {
    now: shared.now,
    newDeck,
    actionSeconds: settings.pokerActionSeconds,
    handsPerLevel: settings.pokerHandsPerLevel,
    startingChips: settings.pokerStartingChips,
  };

  function findByJoinCode(code) {
    const wanted = String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (!wanted) return null;
    return Object.values(tables).find((table) => table.joinCode === wanted) || null;
  }

  function seatFor(table, token) {
    if (!table || !token) return null;
    return SEATS.find((seat) => table.players?.[seat]?.token === token) || null;
  }

  function potCents(table) {
    const buyIn = parseUsd(table.buyInUsd) ?? 0;
    return SEATS.reduce(
      (sum, seat) => sum + shared.paymentCents(payments[table.players[seat]?.paymentId], buyIn),
      0,
    );
  }

  function resolve(table) {
    if (table.phase !== "resolved" || table.claimCodeHash || table.potUsd) return;
    if (table.demo) {
      const buyIn = parseUsd(table.buyInUsd) ?? 0;
      table.potCents = buyIn * 2;
      table.potUsd = centsToUsd(table.potCents);
      return;
    }
    shared.issueCode(table, potCents(table));
  }

  function newPlayer(seat, name) {
    return {
      seat,
      name,
      token: shared.newToken(),
      paymentId: null,
      checkoutUrl: null,
      paid: false,
      attempt: 0,
      joinedAt: nowIso(),
    };
  }

  function beginIfFunded(table) {
    const seated = SEATS.filter((seat) => table.players[seat]);
    if (seated.length !== 2 || !seated.every((seat) => table.players[seat].paid)) return;
    if (table.phase !== "waiting" && table.phase !== "awaiting_deposits") return;
    table.phase = "playing";
    table.startedAt = nowIso();
    table.stacks = { a: settings.pokerStartingChips, b: settings.pokerStartingChips };
    table.handNumber = 0;
    table.button = "a";
    startHand(table, ctx);
    resolve(table);
    playHouse(table);
  }

  // A demo table seats House opposite the player. It checks when it can and
  // calls modest bets, so one person can play the hand through.
  function houseAction(table, seat) {
    const legal = legalActions(table, seat);
    if (!legal) return null;
    if (legal.check) return { action: "check" };
    const stack = table.stacks[seat];
    const comfortable = Math.max(table.hand.bigBlind * 6, Math.floor(stack * 0.35));
    if (legal.call && legal.toCall <= comfortable) return { action: "call" };
    return { action: "fold" };
  }

  function playHouse(table) {
    if (!table.demo) return false;
    let moved = false;
    for (let i = 0; i < 12; i += 1) {
      const hand = table.hand;
      if (table.phase !== "playing" || !hand || !table.players[hand.toAct]?.bot) break;
      const choice = houseAction(table, hand.toAct);
      if (!choice) break;
      const result = applyAction(table, hand.toAct, choice, ctx);
      if (!result.ok) break;
      moved = true;
      resolve(table);
    }
    return moved;
  }

  async function refresh(table) {
    let changed = false;
    for (const seat of SEATS) {
      const player = table.players[seat];
      const payment = player?.paymentId ? payments[player.paymentId] : null;
      if (!payment || player.paid) continue;
      const before = payment.status;
      await shared.syncPayment(payment);
      if (payment.status === "paid") player.paid = true;
      if (payment.status !== before) changed = true;
    }
    const phase = table.phase;
    beginIfFunded(table);
    if (applyTimeout(table, ctx)) {
      resolve(table);
      changed = true;
    }
    if (playHouse(table)) changed = true;
    if (changed || phase !== table.phase) store.save();
    return table;
  }

  function statusFor(table, seat) {
    const player = table.players[seat];
    if (!player) return "empty";
    if (player.paid) return "paid";
    return payments[player.paymentId]?.status || "pending";
  }

  function view(table, seat) {
    const hand = table.hand;
    const you = seat ? table.players[seat] : null;
    const seated = SEATS.filter((s) => table.players[s]);
    const buyIn = parseUsd(table.buyInUsd) ?? 0;
    const last = table.lastHand
      ? { ...table.lastHand, yourCards: seat ? table.lastHand.hole?.[seat] || null : null }
      : null;

    return {
      table: {
        id: table.id,
        joinCode: table.joinCode,
        phase: table.phase,
        buyInUsd: table.buyInUsd,
        demo: Boolean(table.demo),
        bot: Boolean(table.bot),
        startingChips: settings.pokerStartingChips,
        handNumber: table.handNumber || 0,
        winnerSeat: table.phase === "resolved" ? table.winnerSeat : null,
        createdAt: table.createdAt,
        resolvedAt: table.resolvedAt || null,
      },
      you: you
        ? {
            seat,
            name: you.name,
            paid: Boolean(you.paid),
            status: statusFor(table, seat),
            simulated: Boolean(payments[you.paymentId]?.simulated),
            checkoutUrl: you.checkoutUrl || null,
            isWinner: table.phase === "resolved" && table.winnerSeat === seat,
          }
        : null,
      players: seated.map((s) => ({
        seat: s,
        name: table.players[s].name,
        paid: Boolean(table.players[s].paid),
        status: statusFor(table, s),
        stack: table.stacks?.[s] ?? null,
        bet: hand?.bets[s] ?? 0,
        allIn: Boolean(table.stacks && table.stacks[s] === 0 && hand),
        isButton: hand ? hand.button === s : false,
        cards: hand && s === seat ? hand.hole[s] : null,
      })),
      hand: hand
        ? {
            number: hand.number,
            street: hand.street,
            level: hand.level,
            smallBlind: hand.smallBlind,
            bigBlind: hand.bigBlind,
            board: hand.board,
            pot: hand.contributed.a + hand.contributed.b,
            bets: hand.bets,
            toAct: hand.toAct,
            deadline: hand.deadline ? new Date(hand.deadline).toISOString() : null,
            legal: seat ? legalActions(table, seat) : null,
            log: hand.log.slice(-12),
          }
        : null,
      lastHand: last,
      pot: {
        buyInUsd: table.buyInUsd,
        potUsd: table.phase === "resolved" ? table.potUsd : centsToUsd(buyIn * 2),
        funded: seated.filter((s) => table.players[s].paid).length,
        seats: seated.length,
      },
      result:
        table.phase === "resolved"
          ? {
              winnerSeat: table.winnerSeat,
              youWon: seat ? table.winnerSeat === seat : false,
              potUsd: table.potUsd,
              claimCode: table.demo || !seat || table.winnerSeat !== seat ? null : table.claimCode,
              demo: Boolean(table.demo),
              claimed: Boolean(table.claimed),
              codeExpiresAt: table.codeExpiresAt,
            }
          : null,
      demoMode: config.demoMode,
    };
  }

  async function handle(req, res, url) {
    const path = url.pathname;
    const reply = (status, payload) => {
      json(res, status, payload);
      return true;
    };

    if (req.method === "GET" && PAGES[path]) {
      if (await shared.sendFile(res, join(publicDir, PAGES[path]))) return true;
      return reply(404, { error: "Not found." });
    }
    if (await serveGamePage(shared, { game: "poker", publicDir, assets: ASSETS }, req, res, path)) {
      return true;
    }

    if (req.method === "POST" && path === "/api/poker/tables") {
      const body = await readJson(req);
      const name = cleanName(body.name);
      if (!name) return reply(400, { error: "Give your player a name." });
      const id = shared.newId("t");
      const joinCode = shared.newJoinCode((code) => Boolean(findByJoinCode(code)));
      const demo = Boolean(body.demo);
      const withFriend = demo && body.opponent === "friend";
      const buyInUsd = demo ? settings.pokerBuyInUsd : depositAmount(body.buyInUsd, settings.pokerBuyInUsd);
      if (!demo && !buyInUsd) {
        return reply(400, { error: "Enter a deposit from $0.01 to $1,000.00." });
      }
      const player = newPlayer("a", name);
      const players = { a: player };
      if (demo) player.paid = true;
      if (demo && !withFriend) {
        const house = newPlayer("b", "House");
        house.paid = true;
        house.bot = true;
        players.b = house;
      }
      tables[id] = {
        id,
        game: "poker",
        joinCode,
        buyInUsd,
        demo,
        bot: demo && !withFriend,
        phase: "waiting",
        players,
        stacks: null,
        handNumber: 0,
        button: "a",
        hand: null,
        lastHand: null,
        winnerSeat: null,
        loserSeat: null,
        potCents: null,
        potUsd: null,
        claimCode: null,
        claimCodeHash: null,
        claimed: false,
        claimId: null,
        createdAt: nowIso(),
      };
      if (demo && !withFriend) beginIfFunded(tables[id]);
      store.save();
      return reply(201, { tableId: id, joinCode, seat: "a", playerToken: player.token });
    }

    if (req.method === "POST" && path === "/api/poker/join") {
      const body = await readJson(req);
      const name = cleanName(body.name);
      if (!name) return reply(400, { error: "Give your player a name." });
      const table = findByJoinCode(body.joinCode);
      if (!table) return reply(404, { error: "No table has that join code." });
      if (table.players.b) return reply(409, { error: "That table is full." });
      if (table.phase !== "waiting") return reply(409, { error: "That game has already started." });
      table.players.b = newPlayer("b", name);
      if (table.demo) table.players.b.paid = true;
      table.phase = "awaiting_deposits";
      beginIfFunded(table);
      store.save();
      return reply(200, {
        tableId: table.id,
        joinCode: table.joinCode,
        seat: "b",
        playerToken: table.players.b.token,
      });
    }

    const match = path.match(/^\/api\/poker\/tables\/([^/]+)(?:\/([a-z-]+))?$/);
    if (!match) return false;
    const table = tables[decodeURIComponent(match[1])];
    if (!table) return reply(404, { error: "Table not found." });
    const action = match[2] || null;

    if (req.method === "GET" && !action) {
      await refresh(table);
      return reply(200, view(table, seatFor(table, tokenFrom(req, url))));
    }
    if (req.method !== "POST" || !action) return false;

    const body = await readJson(req);
    const seat = seatFor(table, tokenFrom(req, url, body));
    if (!seat) return reply(403, { error: "You are not seated at this table." });
    await refresh(table);
    const player = table.players[seat];

    if (action === "deposit") {
      if (player.paid) return reply(409, { error: "You already paid for this table." });
      const current = player.paymentId ? payments[player.paymentId] : null;
      if (current && shared.OPEN_STATUSES.has(current.status)) {
        return reply(200, {
          paymentId: current.id,
          checkoutUrl: current.checkoutUrl,
          status: current.status,
          reused: true,
        });
      }
      player.attempt += 1;
      const result = await shared.createDeposit(req, {
        game: "poker",
        sourceId: table.id,
        seat,
        amountUsd: table.buyInUsd,
        memo: `Poker buy-in — table ${table.joinCode} — seat ${seat.toUpperCase()}`,
        returnPath: `/poker/table?id=${table.id}`,
        idempotencyKey: `${table.id}-${seat}-${player.attempt}`,
      });
      if (!result.ok) return reply(result.status, { error: result.error });
      player.paymentId = result.payment.id;
      player.checkoutUrl = result.payment.checkoutUrl;
      store.save();
      return reply(201, {
        paymentId: result.payment.id,
        checkoutUrl: result.payment.checkoutUrl,
        status: result.payment.status,
      });
    }

    if (action === "demo-pay") {
      if (!config.demoMode) return reply(404, { error: "Demo payments are off." });
      if (player.paid) return reply(409, { error: "That seat is already funded." });
      const payment = shared.simulateDeposit({
        game: "poker",
        sourceId: table.id,
        seat,
        amountUsd: table.buyInUsd,
      });
      player.paymentId = payment.id;
      player.checkoutUrl = null;
      player.paid = true;
      beginIfFunded(table);
      store.save();
      return reply(200, view(table, seat));
    }

    if (action === "act") {
      const result = applyAction(table, seat, { action: body.action, amount: body.amount }, ctx);
      if (!result.ok) return reply(result.status, { error: result.error });
      playHouse(table);
      resolve(table);
      store.save();
      return reply(200, view(table, seat));
    }

    return false;
  }

  function summary() {
    const rows = Object.values(tables).sort((x, y) => String(y.createdAt).localeCompare(String(x.createdAt)));
    return {
      game: "poker",
      label: "Poker",
      count: rows.length,
      recent: rows.slice(0, 15).map((table) => ({
        id: table.id,
        joinCode: table.joinCode,
        phase: table.phase,
        buyInUsd: table.buyInUsd,
        handNumber: table.handNumber || 0,
        potUsd: table.potUsd,
        winnerSeat: table.winnerSeat,
        claimed: Boolean(table.claimed),
        createdAt: table.createdAt,
        players: SEATS.filter((s) => table.players[s]).map((s) => ({
          seat: s,
          name: table.players[s].name,
          paid: Boolean(table.players[s].paid),
          stack: table.stacks?.[s] ?? null,
        })),
      })),
    };
  }

  return { handle, summary };
}
