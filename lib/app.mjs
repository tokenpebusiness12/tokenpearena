import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { generateCode, generateJoinCode, hashCode, normalizeCode } from "./codes.mjs";
import {
  applyPicks,
  claimView,
  OPEN_STATUSES,
  paymentCents,
  potCentsFor,
  roomView,
} from "./game.mjs";
import { centsToUsd, parseUsd } from "./money.mjs";
import { apiError, createPortalSession, executePayout, settleSimulated } from "./payout.mjs";
import { createChickenRoutes } from "../chicken/routes.mjs";
import { createMinesRoutes } from "../mines/routes.mjs";
import { createPlinkoRoutes } from "../plinko/routes.mjs";
import { createPokerRoutes } from "../poker/routes.mjs";
import { payoutFeed } from "./ticker.mjs";

const MAX_BODY = 64 * 1024;
const SYNC_INTERVAL_MS = 3000;
const CLAIM_SYNC_MS = 3000;
const CATALOG_TTL_MS = 60_000;
const EVM_ADDRESS = /^0x[a-fA-F0-9]{40}$/;
const SOL_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const BTC_ADDRESS = /^(bc1|[13])[a-zA-HJ-NP-Z0-9]{25,90}$/;
const SUI_ADDRESS = /^0x[a-fA-F0-9]{64}$/;
const TRON_ADDRESS = /^T[1-9A-HJ-NP-Za-km-z]{33}$/;

function validAddress(family, value) {
  if (family === "EVM") return EVM_ADDRESS.test(value);
  if (family === "SOL") return SOL_ADDRESS.test(value);
  if (family === "BTC") return BTC_ADDRESS.test(value);
  if (family === "SUI") return SUI_ADDRESS.test(value);
  if (family === "TRON") return TRON_ADDRESS.test(value);
  return value.length >= 16;
}

function addressError(family) {
  if (family === "EVM") return "Enter an EVM wallet address (0x followed by 40 hex characters).";
  if (family === "SOL") return "Enter a Solana wallet address.";
  if (family === "BTC") return "Enter a Bitcoin wallet address.";
  if (family === "SUI") return "Enter a Sui wallet address.";
  if (family === "TRON") return "Enter a Tron wallet address.";
  return `Enter a ${family} wallet address.`;
}

const NETWORKS = {
  "1": { name: "mainnet", label: "Ethereum", explorer: "https://etherscan.io" },
  "8453": { name: "mainnet", label: "Base", explorer: "https://basescan.org" },
  "42161": { name: "mainnet", label: "Arbitrum One", explorer: "https://arbiscan.io" },
  "137": { name: "mainnet", label: "Polygon", explorer: "https://polygonscan.com" },
  "11155111": { name: "testnet", label: "Ethereum Sepolia", explorer: "https://sepolia.etherscan.io" },
  "84532": { name: "testnet", label: "Base Sepolia", explorer: "https://sepolia.basescan.org" },
  "421614": { name: "testnet", label: "Arbitrum Sepolia", explorer: "https://sepolia.arbiscan.io" },
};

function networkInfo(chainId, destAsset) {
  const known = NETWORKS[String(chainId)] || {
    name: "custom",
    label: `Chain ${chainId}`,
    explorer: "",
  };
  const asset = destAsset || "USDC";
  const pill =
    known.name === "testnet"
      ? `${known.label} · test ${asset}`
      : known.name === "mainnet"
        ? `${known.label} · ${asset} · mainnet`
        : `${known.label} · ${asset}`;
  return { network: known.name, label: known.label, explorer: known.explorer, pill };
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".ico": "image/x-icon",
};

const STATIC_FILES = new Set([
  "styles.css",
  "app.js",
  "room.js",
  "claim.js",
  "console.js",
  "ui.js",
  "house.js",
  "home.js",
  "favicon.svg",
  "logo.svg",
]);
const PAGES = {
  "/claim": "claim.html",
};

const HIDDEN_PAGES = new Set([
  "/games",
  "/room",
  "/fair",
  "/mines",
  "/mines/",
  "/plinko",
  "/plinko/",
  "/poker",
  "/poker/",
  "/poker/table",
  "/chicken",
  "/chicken/",
]);

function redirectHome(res, path, search = "") {
  const keepSearch = path === "/mines" || path === "/mines/";
  res.writeHead(302, {
    Location: keepSearch ? `/${search}` : "/",
    "Cache-Control": "no-store",
  });
  res.end();
}

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error("Request body too large");
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function requestOrigin(req) {
  const proto = String(req.headers["x-forwarded-proto"] || "http").split(",")[0].trim();
  const host = req.headers.host || "localhost";
  return `${proto}://${host}`;
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a ?? ""));
  const right = Buffer.from(String(b ?? ""));
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function cleanName(raw) {
  const name = String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, 24);
  return name || null;
}

function nowIso() {
  return new Date().toISOString();
}

function createLimiter({ windowMs = 60_000, max = 10 } = {}) {
  const hits = new Map();
  return (key) => {
    const now = Date.now();
    const row = hits.get(key);
    if (!row || now - row.start > windowMs) {
      hits.set(key, { start: now, count: 1 });
      return true;
    }
    row.count += 1;
    return row.count <= max;
  };
}

function clientIp(req) {
  return String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || req.socket.remoteAddress || "unknown";
}

function tokenFrom(req, url, body) {
  return String(
    body?.playerToken || req.headers["x-player-token"] || url.searchParams.get("token") || "",
  ).trim();
}

// Tests and older deployments build a config without the game settings, so
// every game reads its settings through these defaults.
export function gameSettings(config) {
  return {
    pokerBuyInUsd: config.pokerBuyInUsd || config.entryFeeUsd,
    pokerStartingChips: config.pokerStartingChips || 1000,
    pokerHandsPerLevel: config.pokerHandsPerLevel || 6,
    pokerActionSeconds: config.pokerActionSeconds || 60,
    houseBuyIns: config.houseBuyIns?.length ? config.houseBuyIns : ["1.00", "2.00", "5.00"],
    houseMaxPayoutUsd: config.houseMaxPayoutUsd || "25.00",
    houseEdgeBps: config.houseEdgeBps ?? 100,
  };
}

export function createApp({
  config,
  store,
  client,
  publicDir,
  viewsDir = publicDir,
  gamesDir = join(publicDir, ".."),
  log = console,
  sleep,
  now = () => Date.now(),
  pokerDeck,
}) {
  const { rooms, claims, payments, tables, sessions } = store.state;
  const settings = gameSettings(config);
  const portal = createPortalSession({
    client,
    email: config.portalEmail,
    password: config.portalPassword,
  });
  const allowClaim = createLimiter({ windowMs: 60_000, max: 12 });
  let payoutCatalog = null;

  async function portalCall(fn) {
    let token = await portal.get();
    let result = await fn(token);
    if (result.status === 401) {
      portal.clear();
      token = await portal.get(true);
      result = await fn(token);
    }
    return result;
  }

  // The payout tokens come from TokenPe's own payout catalog, which is the
  // source of truth for what the API will quote. The catalog is stable for a
  // demo, so it is cached briefly.
  async function loadPayoutOptions(force = false) {
    if (!force && payoutCatalog && Date.now() - payoutCatalog.at < CATALOG_TTL_MS) {
      return payoutCatalog;
    }

    const net = networkInfo(config.payoutChainId, config.payoutDestAsset);
    if (!config.portalEmail || !config.portalPassword) {
      payoutCatalog = {
        at: Date.now(),
        options: [
          {
            id: config.payoutAsset,
            chainId: config.payoutChainId,
            chain: net.label,
            family: "EVM",
            symbol: config.payoutDestAsset,
          },
        ],
        families: [{ family: "EVM", label: "EVM" }],
      };
      return payoutCatalog;
    }

    const res = await portalCall((token) => client.portalPayoutOptions(token));
    if (!res.ok) throw new Error(apiError(res));

    const tokens = Array.isArray(res.body?.withdrawTokens) ? res.body.withdrawTokens : [];
    payoutCatalog = {
      at: Date.now(),
      options: tokens.map((token) => ({
        id: token.id,
        chainId: String(token.chainId),
        chain: token.chain,
        family: token.family,
        symbol: token.symbol,
      })),
      families: Array.isArray(res.body?.families) ? res.body.families : [],
    };
    return payoutCatalog;
  }

  function findRoom(id) {
    return rooms[id] || null;
  }

  function findRoomByJoinCode(code) {
    const wanted = String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (!wanted) return null;
    return Object.values(rooms).find((room) => room.joinCode === wanted) || null;
  }

  // A winning code can come from any game: an arena room, a poker table or a
  // house session. Each carries the same claim fields.
  function findPrizeByCodeHash(hash) {
    for (const collection of [rooms, tables, sessions]) {
      const found = Object.values(collection).find((prize) => prize.claimCodeHash === hash);
      if (found) return found;
    }
    return null;
  }

  function issueCode(prize, potCents) {
    let code = "";
    let hash = "";
    for (let i = 0; i < 10; i += 1) {
      code = generateCode();
      hash = hashCode(code);
      if (hash && !findPrizeByCodeHash(hash)) break;
    }
    prize.potCents = potCents;
    prize.potUsd = centsToUsd(potCents);
    prize.claimCode = code;
    prize.claimCodeHash = hash;
    prize.claimed = false;
    prize.claimId = null;
    prize.resolvedAt = nowIso();
    prize.codeExpiresAt = new Date(Date.now() + config.claimTtlHours * 3_600_000).toISOString();
  }

  function seatForToken(room, token) {
    if (!room || !token) return null;
    for (const seat of ["a", "b"]) {
      if (room.players?.[seat]?.token === token) return seat;
    }
    return null;
  }

  function markPaid(payment) {
    payment.status = "paid";
    if (payment.game) return;
    const room = rooms[payment.roomId];
    const seat = room?.players?.[payment.seat];
    if (seat) seat.paid = true;
  }

  function syncRoomPhase(room) {
    const seats = ["a", "b"].filter((s) => room.players?.[s]);
    if (
      seats.length === 2 &&
      seats.every((s) => room.players[s].paid) &&
      (room.phase === "waiting" || room.phase === "awaiting_deposits")
    ) {
      room.phase = "playing";
      room.startedAt = nowIso();
      room.round = 1;
      room.picks = { a: null, b: null };
      room.reveal = null;
      room.winnerSeat = null;
    }
  }

  async function syncPayment(payment) {
    if (!payment?.id || payment.simulated || !OPEN_STATUSES.has(payment.status)) return payment;
    const now = Date.now();
    const interval = config.syncIntervalMs ?? SYNC_INTERVAL_MS;
    if (payment.lastSyncAt && now - payment.lastSyncAt < interval) return payment;
    payment.lastSyncAt = now;

    const res = await client.getCheckoutPayment(payment.id);
    if (!res.ok) {
      payment.lastSyncError = apiError(res);
      return payment;
    }
    const upstream = res.body?.payment || {};
    payment.status = upstream.status || payment.status;
    payment.txHash = upstream.txHash || null;
    payment.merchantNetUsd = upstream.merchantNetUsd ?? payment.merchantNetUsd;
    payment.buyerTotalUsd = upstream.buyerTotalUsd ?? payment.buyerTotalUsd;
    payment.syncedAt = nowIso();
    if (payment.status === "paid") markPaid(payment);
    return payment;
  }

  async function refreshRoom(room) {
    const ids = ["a", "b"]
      .map((seat) => room.players?.[seat]?.paymentId)
      .filter(Boolean);
    if (!ids.length) return room;
    const rows = ids.map((id) => payments[id]).filter(Boolean);
    const before = room.phase;
    const statuses = rows.map((payment) => payment.status);
    await Promise.all(rows.map((payment) => syncPayment(payment)));
    syncRoomPhase(room);
    const changed =
      room.phase !== before || rows.some((payment, index) => payment.status !== statuses[index]);
    if (changed) store.save();
    return room;
  }

  function finalizeWin(room, winnerSeat) {
    room.phase = "resolved";
    room.winnerSeat = winnerSeat;
    room.loserSeat = winnerSeat === "a" ? "b" : "a";
    issueCode(room, potCentsFor(room, payments));
  }

  function view(room, seat) {
    return roomView({ room, payments, seat, demoMode: config.demoMode });
  }

  async function runClaim(claim) {
    try {
      await executePayout({ claim, config, client, portal, log, sleep });
    } catch (err) {
      claim.status = "failed";
      claim.error = err?.message || "The payout failed.";
    }
    claim.retrySafe = claim.status === "failed" && /no funds moved/i.test(claim.error || "");
    claim.updatedAt = nowIso();
    store.save();
  }

  // A Dynamic flow can settle after the create request returns. Refresh a
  // processing claim from the withdrawal row so the claim page reaches a
  // terminal state without keeping the function alive.
  async function refreshClaim(claim) {
    if (claim.status !== "processing" || !claim.withdrawalId) return claim;
    const now = Date.now();
    const interval = config.claimSyncIntervalMs ?? CLAIM_SYNC_MS;
    if (claim.lastSyncAt && now - claim.lastSyncAt < interval) return claim;
    claim.lastSyncAt = now;

    const res = await client.getWithdrawal(claim.withdrawalId);
    if (!res.ok || !res.body?.withdrawal) return claim;

    const w = res.body.withdrawal;
    claim.mode = w.mode || claim.mode || null;
    claim.flowId = w.withdrawFlowId || claim.flowId || null;

    if (w.status === "settled") {
      claim.status = "paid";
      claim.txHash = w.txHash || null;
      claim.paidAt = nowIso();
      claim.error = null;
    } else if (w.status === "failed" || w.status === "cancelled") {
      claim.status = "failed";
      claim.error = w.lastError || `Withdrawal ${w.status}.`;
    } else if (w.status === "pending_approval") {
      claim.status = "pending_approval";
      claim.notes = "Withdrawal needs platform approval before it settles.";
    }

    claim.updatedAt = nowIso();
    store.save();
    return claim;
  }

  function consoleAuthorized(req) {
    const header = String(req.headers.authorization || "");
    const [scheme, encoded] = header.split(" ");
    if (scheme !== "Basic" || !encoded) return false;
    const decoded = Buffer.from(encoded, "base64").toString("utf8");
    const index = decoded.indexOf(":");
    if (index < 0) return false;
    const user = decoded.slice(0, index);
    const pass = decoded.slice(index + 1);
    return safeEqual(user, config.consoleUser) && safeEqual(pass, config.consolePassword);
  }

  async function sendFile(res, path) {
    try {
      const buf = await readFile(path);
      res.writeHead(200, {
        "Content-Type": MIME[extname(path)] || "application/octet-stream",
        "Cache-Control": "no-store",
      });
      res.end(buf);
      return true;
    } catch {
      return false;
    }
  }

  // Every game takes entries through the same hosted checkout. The payment row
  // records the game and its table or session so the game can read it back.
  async function createDeposit(req, { game, sourceId, seat = null, amountUsd, memo, returnPath, idempotencyKey }) {
    if (!config.apiKey) {
      return { ok: false, status: 503, error: "Checkout is unavailable right now." };
    }
    const origin = config.baseUrl || requestOrigin(req);
    const sep = returnPath.includes("?") ? "&" : "?";
    const resPay = await client.createPayment({
      amount: amountUsd,
      memo,
      successUrl: `${origin}${returnPath}`,
      cancelUrl: `${origin}${returnPath}${sep}canceled=1`,
      metadata: { arena: "tokenpe-arena", game, sourceId, ...(seat ? { seat } : {}) },
      idempotencyKey,
    });
    if (!resPay.ok) {
      return { ok: false, status: resPay.status === 401 ? 502 : resPay.status, error: apiError(resPay) };
    }
    const upstream = resPay.body?.payment || {};
    if (!upstream.id) return { ok: false, status: 502, error: "TokenPe did not return a payment." };

    payments[upstream.id] = {
      id: upstream.id,
      game,
      sourceId,
      seat,
      amountUsd,
      status: upstream.status || "pending",
      merchantNetUsd: upstream.merchantNetUsd || null,
      buyerTotalUsd: upstream.buyerTotalUsd || null,
      checkoutUrl: upstream.checkoutUrl || null,
      simulated: false,
      createdAt: nowIso(),
    };
    store.save();
    return { ok: true, payment: payments[upstream.id] };
  }

  function simulateDeposit({ game, sourceId, seat = null, amountUsd }) {
    const id = `sim_${randomBytes(6).toString("hex")}`;
    payments[id] = {
      id,
      game,
      sourceId,
      seat,
      amountUsd,
      status: "paid",
      merchantNetUsd: amountUsd,
      buyerTotalUsd: amountUsd,
      checkoutUrl: null,
      simulated: true,
      createdAt: nowIso(),
    };
    store.save();
    return payments[id];
  }

  const shared = {
    config,
    settings,
    store,
    payments,
    log,
    now,
    json,
    readJson,
    sendFile,
    tokenFrom,
    cleanName,
    nowIso,
    newToken: () => randomBytes(24).toString("base64url"),
    newId: (prefix) => `${prefix}_${randomBytes(5).toString("hex")}`,
    newJoinCode(taken) {
      let code = "";
      for (let i = 0; i < 10; i += 1) {
        code = generateJoinCode();
        if (!taken(code) && !findRoomByJoinCode(code)) break;
      }
      return code;
    },
    syncPayment,
    createDeposit,
    simulateDeposit,
    issueCode,
    paymentCents,
    OPEN_STATUSES,
  };

  const games = [
    createPokerRoutes(shared, { publicDir: join(gamesDir, "poker", "public"), newDeck: pokerDeck }),
    createMinesRoutes(shared, { publicDir: join(gamesDir, "mines", "public") }),
    createPlinkoRoutes(shared, { publicDir: join(gamesDir, "plinko", "public") }),
    createChickenRoutes(shared, { publicDir: join(gamesDir, "chicken", "public") }),
  ];

  async function handle(req, res) {
    const url = new URL(req.url || "/", requestOrigin(req));
    const path = url.pathname;

    if (path === "/console" || path.startsWith("/api/console/")) {
      if (!consoleAuthorized(req)) {
        res.writeHead(401, {
          "WWW-Authenticate": 'Basic realm="arena", charset="UTF-8"',
          "Content-Type": "text/plain; charset=utf-8",
        });
        res.end("Sign in to open the merchant console.");
        return;
      }
    }

    if (req.method === "GET" && path === "/healthz") {
      return json(res, 200, {
        ok: true,
        keyConfigured: Boolean(config.apiKey),
        payoutMode: config.payoutMode,
        demoMode: config.demoMode,
        stateStore: store.usingKv ? "kv" : "file",
        rooms: Object.keys(rooms).length,
        claims: Object.keys(claims).length,
      });
    }

    if (req.method === "GET" && path === "/api/config") {
      const net = networkInfo(config.payoutChainId, config.payoutDestAsset);
      return json(res, 200, {
        app: "tokenpe-arena",
        network: net.network,
        networkLabel: net.label,
        networkPill: net.pill,
        entryFeeUsd: config.entryFeeUsd,
        games: {
          poker: {
            buyInUsd: settings.pokerBuyInUsd,
            startingChips: settings.pokerStartingChips,
            actionSeconds: settings.pokerActionSeconds,
          },
          house: {
            buyIns: settings.houseBuyIns,
            maxPayoutUsd: settings.houseMaxPayoutUsd,
            edgeBps: settings.houseEdgeBps,
          },
        },
        claimTtlHours: config.claimTtlHours,
        demoMode: config.demoMode,
        payoutMode: config.payoutMode,
        payout: {
          asset: config.payoutAsset,
          chainId: config.payoutChainId,
          destAsset: config.payoutDestAsset,
          explorer: net.explorer,
        },
        keyConfigured: Boolean(config.apiKey),
        operatorsUrl: config.operatorsUrl,
      });
    }

    if (req.method === "GET" && path === "/api/payouts") {
      return json(res, 200, { payouts: payoutFeed(claims) });
    }

    if (req.method === "POST" && path === "/api/rooms") {
      const body = await readJson(req);
      const name = cleanName(body.name);
      if (!name) return json(res, 400, { error: "Give your player a name." });

      const id = `r_${randomBytes(5).toString("hex")}`;
      let joinCode = "";
      for (let i = 0; i < 10; i += 1) {
        joinCode = generateJoinCode();
        if (!findRoomByJoinCode(joinCode)) break;
      }
      const token = randomBytes(24).toString("base64url");
      const createdAt = nowIso();
      rooms[id] = {
        id,
        joinCode,
        entryFeeUsd: config.entryFeeUsd,
        phase: "waiting",
        players: {
          a: {
            seat: "a",
            name,
            token,
            paymentId: null,
            checkoutUrl: null,
            paid: false,
            attempt: 0,
            joinedAt: createdAt,
          },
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
        createdAt,
        resolvedAt: null,
        codeExpiresAt: null,
      };
      store.save();
      return json(res, 201, { roomId: id, joinCode, seat: "a", playerToken: token });
    }

    if (req.method === "POST" && path === "/api/join") {
      const body = await readJson(req);
      const name = cleanName(body.name);
      if (!name) return json(res, 400, { error: "Give your player a name." });

      const room = findRoomByJoinCode(body.joinCode);
      if (!room) return json(res, 404, { error: "No room has that join code." });
      if (room.players.b) return json(res, 409, { error: "That room is full." });
      if (room.phase !== "waiting") return json(res, 409, { error: "That game has already started." });

      const token = randomBytes(24).toString("base64url");
      room.players.b = {
        seat: "b",
        name,
        token,
        paymentId: null,
        checkoutUrl: null,
        paid: false,
        attempt: 0,
        joinedAt: nowIso(),
      };
      room.phase = "awaiting_deposits";
      store.save();
      return json(res, 200, { roomId: room.id, joinCode: room.joinCode, seat: "b", playerToken: token });
    }

    const roomMatch = path.match(/^\/api\/rooms\/([^/]+)$/);
    if (req.method === "GET" && roomMatch) {
      const room = findRoom(decodeURIComponent(roomMatch[1]));
      if (!room) return json(res, 404, { error: "Room not found." });
      const seat = seatForToken(room, tokenFrom(req, url));
      await refreshRoom(room);
      return json(res, 200, view(room, seat));
    }

    const depositMatch = path.match(/^\/api\/rooms\/([^/]+)\/deposit$/);
    if (req.method === "POST" && depositMatch) {
      const room = findRoom(decodeURIComponent(depositMatch[1]));
      if (!room) return json(res, 404, { error: "Room not found." });
      if (!config.apiKey) {
        return json(res, 503, { error: "Checkout is unavailable right now." });
      }

      const body = await readJson(req);
      const seat = seatForToken(room, tokenFrom(req, url, body));
      if (!seat) return json(res, 403, { error: "You are not seated in this room." });

      await refreshRoom(room);
      const player = room.players[seat];
      if (player.paid) return json(res, 409, { error: "You already paid for this game." });

      const current = player.paymentId ? payments[player.paymentId] : null;
      if (current && OPEN_STATUSES.has(current.status)) {
        return json(res, 200, {
          paymentId: current.id,
          checkoutUrl: current.checkoutUrl,
          amountUsd: current.amountUsd,
          status: current.status,
          reused: true,
        });
      }

      player.attempt = (player.attempt || 0) + 1;
      const origin = config.baseUrl || requestOrigin(req);
      const resPay = await client.createPayment({
        amount: room.entryFeeUsd,
        memo: `Arena entry — room ${room.joinCode} — seat ${seat.toUpperCase()}`,
        successUrl: `${origin}/room?id=${room.id}`,
        cancelUrl: `${origin}/room?id=${room.id}&canceled=1`,
        metadata: { arena: "tokenpe-arena", roomId: room.id, seat },
        idempotencyKey: `${room.id}-${seat}-${player.attempt}`,
      });

      if (!resPay.ok) {
        return json(res, resPay.status === 401 ? 502 : resPay.status, { error: apiError(resPay) });
      }

      const upstream = resPay.body?.payment || {};
      if (!upstream.id) return json(res, 502, { error: "TokenPe did not return a payment." });

      payments[upstream.id] = {
        id: upstream.id,
        roomId: room.id,
        seat,
        amountUsd: room.entryFeeUsd,
        status: upstream.status || "pending",
        merchantNetUsd: upstream.merchantNetUsd || null,
        buyerTotalUsd: upstream.buyerTotalUsd || null,
        checkoutUrl: upstream.checkoutUrl || null,
        simulated: false,
        createdAt: nowIso(),
      };
      player.paymentId = upstream.id;
      player.checkoutUrl = upstream.checkoutUrl || null;
      store.save();

      return json(res, 201, {
        paymentId: upstream.id,
        checkoutUrl: upstream.checkoutUrl || null,
        amountUsd: room.entryFeeUsd,
        status: payments[upstream.id].status,
      });
    }

    const pickMatch = path.match(/^\/api\/rooms\/([^/]+)\/pick$/);
    if (req.method === "POST" && pickMatch) {
      const room = findRoom(decodeURIComponent(pickMatch[1]));
      if (!room) return json(res, 404, { error: "Room not found." });

      const body = await readJson(req);
      const seat = seatForToken(room, tokenFrom(req, url, body));
      if (!seat) return json(res, 403, { error: "You are not seated in this room." });

      await refreshRoom(room);
      const result = applyPicks(room, seat, body.move);
      if (!result.ok) return json(res, result.status, { error: result.error });
      if (result.resolved) finalizeWin(room, result.outcome);

      store.save();
      return json(res, 200, { ...view(room, seat), draw: Boolean(result.draw) });
    }

    if (req.method === "POST" && path === "/api/demo/pay") {
      if (!config.demoMode) return json(res, 404, { error: "Demo payments are off." });
      const body = await readJson(req);
      const room = findRoom(String(body.roomId || ""));
      if (!room) return json(res, 404, { error: "Room not found." });
      const seat = seatForToken(room, tokenFrom(req, url, body));
      if (!seat) return json(res, 403, { error: "You are not seated in this room." });

      const player = room.players[seat];
      if (player.paid) return json(res, 409, { error: "That seat is already funded." });

      const id = `sim_${randomBytes(6).toString("hex")}`;
      payments[id] = {
        id,
        roomId: room.id,
        seat,
        amountUsd: room.entryFeeUsd,
        status: "paid",
        merchantNetUsd: room.entryFeeUsd,
        buyerTotalUsd: room.entryFeeUsd,
        checkoutUrl: null,
        simulated: true,
        createdAt: nowIso(),
      };
      player.paymentId = id;
      player.checkoutUrl = null;
      player.paid = true;
      syncRoomPhase(room);
      store.save();
      return json(res, 200, view(room, seat));
    }

    if (req.method === "GET" && path === "/api/payout-options") {
      try {
        const catalog = await loadPayoutOptions();
        return json(res, 200, {
          options: catalog.options,
          families: catalog.families,
          sourceAsset: config.payoutAsset,
        });
      } catch (err) {
        return json(res, 502, { error: err.message || "Could not load the payout catalog." });
      }
    }

    if (req.method === "POST" && path === "/api/claims") {
      if (!allowClaim(clientIp(req))) {
        return json(res, 429, { error: "Too many claim attempts. Wait a minute and try again." });
      }
      const body = await readJson(req);
      const code = normalizeCode(body.code);
      if (!code) return json(res, 400, { error: "That code does not look right." });

      const wallet = String(body.walletAddress || "").trim();
      if (!wallet) return json(res, 400, { error: "Enter the wallet address to be paid." });

      const destAsset = String(body.destAsset || "").trim();
      const destChainId = String(body.destChainId || "").trim();
      let option = null;
      if (destAsset) {
        let catalog;
        try {
          catalog = await loadPayoutOptions();
        } catch (err) {
          return json(res, 502, { error: err.message || "Could not load the payout catalog." });
        }
        option = catalog.options.find(
          (row) => row.id === destAsset && String(row.chainId) === destChainId,
        );
        if (!option) {
          return json(res, 400, { error: "Choose one of the supported payout tokens." });
        }
      }

      const family = option?.family || "EVM";
      if (!validAddress(family, wallet)) {
        return json(res, 400, { error: addressError(family) });
      }

      const hash = hashCode(code);
      const room = findPrizeByCodeHash(hash);
      if (!room) return json(res, 400, { error: "That code is not valid." });
      if (room.claimed) return json(res, 409, { error: "That code has already been claimed." });
      if (!room.codeExpiresAt || Date.now() > Date.parse(room.codeExpiresAt)) {
        return json(res, 410, { error: "That code has expired." });
      }

      const potCents =
        room.potCents ?? potCentsFor(room, payments) ?? (parseUsd(room.entryFeeUsd) || 0) * 2;
      const createdAt = nowIso();
      const claim = {
        id: `c_${randomBytes(6).toString("hex")}`,
        game: room.game || "rps",
        roomId: room.id,
        seat: room.winnerSeat || null,
        walletAddress: wallet,
        destChainId: option?.chainId || null,
        destAsset: option?.id || null,
        destChain: option?.chain || null,
        destSymbol: option?.symbol || null,
        destFamily: option?.family || null,
        potCents,
        potUsd: centsToUsd(potCents),
        status: "pending",
        payoutMode: config.payoutMode,
        codeHash: hash,
        simulated: config.payoutMode === "simulated",
        withdrawalId: null,
        txHash: null,
        error: null,
        attempts: [],
        createdAt,
        updatedAt: createdAt,
        paidAt: null,
      };

      room.claimed = true;
      room.claimId = claim.id;
      room.claimedAt = createdAt;
      claims[claim.id] = claim;
      store.save();

      await runClaim(claim);
      return json(res, 200, { claimId: claim.id, status: claim.status, potUsd: claim.potUsd });
    }

    const claimMatch = path.match(/^\/api\/claims\/([^/]+)$/);
    if (req.method === "GET" && claimMatch) {
      const claim = claims[decodeURIComponent(claimMatch[1])];
      if (!claim) return json(res, 404, { error: "Claim not found." });
      await refreshClaim(claim);
      return json(res, 200, { claim: claimView(claim) });
    }

    if (req.method === "GET" && path === "/api/console/summary") {
      const net = networkInfo(config.payoutChainId, config.payoutDestAsset);
      const [balance, list] = await Promise.all([client.getBalance(), client.listPayments(25)]);
      await Promise.all(
        Object.values(claims)
          .filter((claim) => claim.status === "processing")
          .map((claim) => refreshClaim(claim)),
      );
      const sortedRooms = Object.values(rooms)
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
        .slice(0, 25)
        .map((room) => ({
          id: room.id,
          joinCode: room.joinCode,
          phase: room.phase,
          entryFeeUsd: room.entryFeeUsd,
          potUsd: room.potUsd,
          winnerSeat: room.winnerSeat,
          claimed: Boolean(room.claimed),
          createdAt: room.createdAt,
          players: ["a", "b"]
            .filter((s) => room.players?.[s])
            .map((s) => ({
              seat: s,
              name: room.players[s].name,
              paid: Boolean(room.players[s].paid),
            })),
        }));
      const sortedClaims = Object.values(claims)
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
        .slice(0, 50)
        .map(claimView);

      return json(res, 200, {
        config: {
          payoutMode: config.payoutMode,
          payoutAsset: config.payoutAsset,
          payoutChainId: config.payoutChainId,
          network: net.network,
          networkLabel: net.label,
          networkPill: net.pill,
          explorer: net.explorer,
          portalConfigured: Boolean(config.portalEmail && config.portalPassword),
          keyConfigured: Boolean(config.apiKey),
          demoMode: config.demoMode,
          entryFeeUsd: config.entryFeeUsd,
        },
        balance: balance.ok ? balance.body : { error: apiError(balance) },
        payments: list.ok ? list.body.payments || [] : [],
        paymentsError: list.ok ? null : apiError(list),
        rooms: sortedRooms,
        games: games.map((game) => game.summary()),
        claims: sortedClaims,
      });
    }

    const consoleClaimMatch = path.match(/^\/api\/console\/claims\/([^/]+)\/(release|simulate)$/);
    if (req.method === "POST" && consoleClaimMatch) {
      const claim = claims[decodeURIComponent(consoleClaimMatch[1])];
      if (!claim) return json(res, 404, { error: "Claim not found." });
      const action = consoleClaimMatch[2];

      if (action === "simulate") {
        if (!config.demoMode) return json(res, 404, { error: "Demo mode is off." });
        if (claim.status === "paid") return json(res, 409, { error: "That claim is already paid." });
        settleSimulated(claim, "Simulated release from the merchant console.");
        store.save();
        return json(res, 200, { claim: claimView(claim) });
      }

      if (claim.status === "paid") return json(res, 409, { error: "That claim is already paid." });
      claim.status = "pending";
      claim.error = null;
      claim.updatedAt = nowIso();
      store.save();
      await runClaim(claim);
      return json(res, 200, { claim: claimView(claim) });
    }

    if ((req.method === "GET" || req.method === "HEAD") && path === "/") {
      const sent = await sendFile(res, join(publicDir, "index.html"));
      return sent ? undefined : json(res, 404, { error: "Not found." });
    }

    if ((req.method === "GET" || req.method === "HEAD") && HIDDEN_PAGES.has(path)) {
      return redirectHome(res, path, url.search);
    }

    for (const game of games) {
      if (await game.handle(req, res, url)) return;
    }

    if (req.method === "GET" && path === "/console") {
      return (await sendFile(res, join(viewsDir, "console.html")))
        ? undefined
        : json(res, 404, { error: "Not found." });
    }

    if (req.method === "GET" && PAGES[path]) {
      const sent = await sendFile(res, join(publicDir, PAGES[path]));
      return sent ? undefined : json(res, 404, { error: "Not found." });
    }

    if (req.method === "GET" && STATIC_FILES.has(path.slice(1))) {
      const sent = await sendFile(res, join(publicDir, path.slice(1)));
      return sent ? undefined : json(res, 404, { error: "Not found." });
    }

    return json(res, 404, { error: "Not found." });
  }

  const server = createServer(async (req, res) => {
    const started = Date.now();
    const useKv = store.usingKv;
    // Hold the body until shared state is written. The browser follows a
    // create response immediately, and that next request may be another
    // instance that can only see what was already saved.
    const held = [];
    let head = null;
    let committed = false;
    const writeHead = res.writeHead.bind(res);
    const end = res.end.bind(res);
    res.writeHead = (status, headers) => {
      committed = true;
      head = { status, headers };
      return res;
    };
    res.end = (chunk) => {
      if (chunk != null && chunk !== "") held.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return res;
    };

    let flushFailed = false;
    try {
      if (useKv) {
        await store.acquire();
        await store.load();
      }
      await handle(req, res);
      try {
        if (useKv) await store.flushKv();
        else store.flush();
      } catch (err) {
        flushFailed = true;
        log.error(`arena: state write failed: ${err.message}`);
      }
    } catch (err) {
      log.error(`arena: ${req.method} ${req.url} failed after ${Date.now() - started}ms: ${err.message}`);
      if (!committed) json(res, 500, { error: "Something went wrong." });
    } finally {
      if (useKv) {
        try {
          await store.release();
        } catch {
          // The lock expires on its own.
        }
      }
      if (flushFailed) {
        held.length = 0;
        head = null;
        json(res, 500, { error: "Something went wrong." });
      }
      if (head) {
        writeHead(head.status, head.headers);
        end(held.length ? Buffer.concat(held) : undefined);
      } else {
        end();
      }
    }
  });

  return { server, portal };
}
