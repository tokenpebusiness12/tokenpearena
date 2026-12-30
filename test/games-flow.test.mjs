import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createApp } from "../lib/app.mjs";
import { sha256 } from "../lib/fair.mjs";
import { createStore } from "../lib/store.mjs";
import { createTokenpe } from "../lib/tokenpe.mjs";
import { freshDeck } from "../poker/engine.mjs";
import { startFake } from "./fake-tokenpe.mjs";

const PUBLIC = fileURLToPath(new URL("../public/", import.meta.url));

async function boot({ mode = "portal", demoMode = true, pokerDeck, clock } = {}) {
  const fake = await startFake();
  const dir = mkdtempSync(join(tmpdir(), "arena-games-"));
  const config = {
    root: dir,
    port: 0,
    baseUrl: "http://arena.test",
    apiUrl: fake.url,
    apiKey: "tk_test_fake",
    entryFeeUsd: "1.00",
    pokerBuyInUsd: "2.00",
    pokerStartingChips: 1000,
    pokerHandsPerLevel: 6,
    pokerActionSeconds: 30,
    houseBuyIns: ["1.00", "2.00"],
    houseMaxPayoutUsd: "10.00",
    houseEdgeBps: 100,
    demoMode,
    payoutMode: mode,
    payoutAsset: "base:usdc",
    payoutChainId: "84532",
    payoutDestAsset: "USDC",
    payoutAddress: "",
    portalEmail: mode === "portal" ? "owner@arena.test" : "",
    portalPassword: mode === "portal" ? "portal-pass" : "",
    consoleUser: "arena",
    consolePassword: "secret",
    claimTtlHours: 24,
    stateFile: join(dir, "state.json"),
    payoutPollMs: 5,
    payoutPollAttempts: 5,
    syncIntervalMs: 0,
    claimSyncIntervalMs: 0,
  };
  const store = createStore(config.stateFile, { log: { warn() {}, error() {} } });
  const client = createTokenpe({ apiUrl: fake.url, apiKey: config.apiKey });
  const { server } = createApp({
    config,
    store,
    client,
    publicDir: PUBLIC,
    log: { error() {} },
    sleep: async () => {},
    now: clock ? () => clock.t : undefined,
    pokerDeck,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    fake,
    store,
    async close() {
      await new Promise((resolve) => server.close(resolve));
      await fake.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function call(base, path, { method = "GET", body, token } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers["X-Player-Token"] = token;
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : {} };
}

const WALLET = "0x1111111111111111111111111111111111111111";

// Without portal credentials the payout catalog is the configured asset only.
async function claimTo(base, code, { destChainId = "8453" } = {}) {
  const res = await call(base, "/api/claims", {
    method: "POST",
    body: { code, walletAddress: WALLET, destChainId, destAsset: "base:usdc" },
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const claim = await call(base, `/api/claims/${res.body.claimId}`);
  return claim.body.claim;
}

test("a free demo starts funded and never issues a claim", async () => {
  const app = await boot({ demoMode: false });
  try {
    for (const game of ["mines", "plinko", "chicken"]) {
      const created = await call(app.base, `/api/${game}/sessions`, {
        method: "POST",
        body: { name: "Ada", demo: true },
      });
      assert.equal(created.status, 201, game);
      const view = await call(app.base, `/api/${game}/sessions/${created.body.sessionId}`, {
        token: created.body.playerToken,
      });
      assert.equal(view.body.session.phase, "playing");
      assert.equal(view.body.session.demo, true);
      assert.equal(view.body.session.balanceUsd, "10.00");
      assert.equal(view.body.payment, null);
      const ended = await call(app.base, `/api/${game}/sessions/${created.body.sessionId}/cashout`, {
        method: "POST",
        token: created.body.playerToken,
        body: {},
      });
      assert.equal(ended.status, 200, JSON.stringify(ended.body));
      assert.equal(ended.body.result.claimCode, null);
      assert.equal(ended.body.result.demo, true);
      assert.equal(ended.body.result.potUsd, "10.00");
    }

    const table = await call(app.base, "/api/poker/tables", {
      method: "POST",
      body: { name: "Ada", demo: true },
    });
    const playing = await call(app.base, `/api/poker/tables/${table.body.tableId}`, {
      token: table.body.playerToken,
    });
    assert.equal(playing.body.table.phase, "playing");
    assert.equal(playing.body.table.demo, true);
    assert.equal(playing.body.you.paid, true);
    assert.equal(playing.body.pot.funded, 2);
    assert.equal(playing.body.hand.toAct, "a");
    assert.equal(playing.body.players.find((player) => player.seat === "b").name, "House");
    const called = await call(app.base, `/api/poker/tables/${table.body.tableId}/act`, {
      method: "POST",
      token: table.body.playerToken,
      body: { action: "call" },
    });
    assert.equal(called.status, 200, JSON.stringify(called.body));
    assert.equal(called.body.hand.street, "flop");
    assert.equal(called.body.hand.toAct, "a");
    assert.equal(called.body.result, null);
  } finally {
    await app.close();
  }
});

test("a free friend table shows a join code and deals when the friend sits", async () => {
  const app = await boot();
  try {
    const created = await call(app.base, "/api/poker/tables", {
      method: "POST",
      body: { name: "Ada", demo: true, opponent: "friend" },
    });
    assert.equal(created.status, 201);
    assert.match(created.body.joinCode, /^[0-9A-Z]{6}$/);
    const waiting = await call(app.base, `/api/poker/tables/${created.body.tableId}`, {
      token: created.body.playerToken,
    });
    assert.equal(waiting.body.table.phase, "waiting");
    assert.equal(waiting.body.table.bot, false);
    assert.equal(waiting.body.table.joinCode, created.body.joinCode);
    assert.equal(waiting.body.players.length, 1);

    const joined = await call(app.base, "/api/poker/join", {
      method: "POST",
      body: { joinCode: created.body.joinCode, name: "Grace" },
    });
    assert.equal(joined.status, 200);
    const playing = await call(app.base, `/api/poker/tables/${created.body.tableId}`, {
      token: joined.body.playerToken,
    });
    assert.equal(playing.body.table.phase, "playing");
    assert.equal(playing.body.players.find((player) => player.seat === "b").name, "Grace");
    assert.equal(playing.body.you.seat, "b");
  } finally {
    await app.close();
  }
});

test("mines: a checkout buy-in becomes a balance, a cash-out becomes a paid claim", async () => {
  const app = await boot();
  try {
    const created = await call(app.base, "/api/mines/sessions", {
      method: "POST",
      body: { name: "Ada", buyInUsd: "2.00" },
    });
    assert.equal(created.status, 201);
    const { sessionId, playerToken: token } = created.body;
    const path = `/api/mines/sessions/${sessionId}`;

    assert.equal((await call(app.base, path, { token: "nope" })).status, 403);

    const deposit = await call(app.base, `${path}/deposit`, { method: "POST", token });
    assert.equal(deposit.status, 201);
    assert.match(deposit.body.checkoutUrl, /^http:\/\/checkout\.test\/pay\//);
    const payment = app.fake.payments.get(deposit.body.paymentId);
    assert.equal(payment.amountUsd, "2.00");
    assert.deepEqual(payment.metadata, { arena: "tokenpe-arena", game: "mines", sourceId: sessionId });

    const early = await call(app.base, `${path}/start`, { method: "POST", token, body: { betUsd: "1.00", mines: 3 } });
    assert.equal(early.status, 409);

    app.fake.markPaid(deposit.body.paymentId);
    const funded = await call(app.base, path, { token });
    assert.equal(funded.body.session.phase, "playing");
    assert.equal(funded.body.session.balanceUsd, "2.00");
    assert.equal(funded.body.session.fairness.serverSeed, null);

    const start = await call(app.base, `${path}/start`, {
      method: "POST",
      token,
      body: { betUsd: "1.00", mines: 3 },
    });
    assert.equal(start.status, 200);
    assert.equal(start.body.session.balanceUsd, "1.00");
    assert.equal(start.body.active.mineTiles, undefined);

    const round = app.store.state.sessions[sessionId].active;
    const safe = [...Array(25).keys()].filter((tile) => !round.mineTiles.includes(tile));
    await call(app.base, `${path}/reveal`, { method: "POST", token, body: { tile: safe[0] } });
    const blocked = await call(app.base, `${path}/cashout`, { method: "POST", token });
    assert.equal(blocked.status, 409);

    const collected = await call(app.base, `${path}/collect`, { method: "POST", token });
    assert.equal(collected.status, 200);
    // 1.00 × 0.99 × 25/22 = 1.125 → $1.12 back.
    assert.equal(collected.body.session.balanceUsd, "2.12");

    const cashed = await call(app.base, `${path}/cashout`, { method: "POST", token });
    assert.equal(cashed.body.session.phase, "cashed_out");
    assert.equal(cashed.body.result.potUsd, "2.12");
    const { serverSeed, serverSeedHash } = cashed.body.session.fairness;
    assert.equal(sha256(serverSeed), serverSeedHash);

    const claim = await claimTo(app.base, cashed.body.result.claimCode);
    assert.equal(claim.status, "paid");
    assert.equal(claim.game, "mines");
    assert.equal(claim.potUsd, "2.12");
    assert.equal(app.fake.calls.portalCreate.at(-1).body.amount, "2.12");

    const again = await call(app.base, "/api/claims", {
      method: "POST",
      body: { code: cashed.body.result.claimCode, walletAddress: WALLET },
    });
    assert.equal(again.status, 409);
  } finally {
    await app.close();
  }
});

test("plinko: drops move the balance and a cash-out pays it out", async () => {
  const app = await boot({ mode: "simulated" });
  try {
    const created = await call(app.base, "/api/plinko/sessions", { method: "POST", body: { name: "Grace" } });
    const { sessionId, playerToken: token } = created.body;
    const path = `/api/plinko/sessions/${sessionId}`;

    const bad = await call(app.base, "/api/plinko/sessions", {
      method: "POST",
      body: { name: "Grace", buyInUsd: "nope" },
    });
    assert.equal(bad.status, 400);

    const paid = await call(app.base, `${path}/demo-pay`, { method: "POST", token });
    assert.equal(paid.body.session.phase, "playing");
    assert.equal(paid.body.session.balanceUsd, "1.00");
    assert.equal(paid.body.payment.simulated, true);

    let balance = 100;
    for (let i = 0; i < 3; i += 1) {
      const res = await call(app.base, `${path}/drop`, {
        method: "POST",
        token,
        body: { betUsd: "0.10", rows: 12, risk: "medium" },
      });
      assert.equal(res.status, 200);
      const { drop } = res.body.outcome;
      assert.equal(drop.path.length, 12);
      balance = balance - 10 + drop.winCents;
      assert.equal(res.body.session.balanceCents, balance);
    }
    const table = await call(app.base, "/api/plinko/paytable");
    assert.equal(table.body.paytable[16].high[0], 100000);

    const cashed = await call(app.base, `${path}/cashout`, { method: "POST", token });
    if (balance === 0) {
      assert.equal(cashed.body.session.phase, "busted");
      return;
    }
    const claim = await claimTo(app.base, cashed.body.result.claimCode, { destChainId: "84532" });
    assert.equal(claim.status, "paid");
    assert.equal(claim.simulated, true);
    assert.equal(claim.game, "plinko");
  } finally {
    await app.close();
  }
});

// Hand 1 has seat a on the button: cards come off the end of the deck.
function riggedDeck() {
  const order = ["7c", "As", "2h", "Ad", "Ks", "9d", "4c", "Jh", "3s"];
  const rest = freshDeck().filter((card) => !order.includes(card));
  return [...rest, ...order.reverse()];
}

async function seatTable(app) {
  const created = await call(app.base, "/api/poker/tables", { method: "POST", body: { name: "Ada" } });
  assert.equal(created.status, 201);
  const joined = await call(app.base, "/api/poker/join", {
    method: "POST",
    body: { joinCode: created.body.joinCode, name: "Grace" },
  });
  assert.equal(joined.status, 200);
  return { id: created.body.tableId, a: created.body.playerToken, b: joined.body.playerToken };
}

test("poker: two checkout buy-ins, an all-in, and the winner is paid the pot", async () => {
  let dealt = 0;
  const app = await boot({ pokerDeck: () => (dealt++ === 0 ? riggedDeck() : freshDeck()) });
  try {
    const { id, a, b } = await seatTable(app);
    const path = `/api/poker/tables/${id}`;

    for (const token of [a, b]) {
      const dep = await call(app.base, `${path}/deposit`, { method: "POST", token });
      assert.equal(dep.status, 201);
      assert.equal(app.fake.payments.get(dep.body.paymentId).amountUsd, "2.00");
      app.fake.markPaid(dep.body.paymentId);
    }

    const viewA = await call(app.base, path, { token: a });
    assert.equal(viewA.body.table.phase, "playing");
    assert.equal(viewA.body.hand.toAct, "a");
    const mine = viewA.body.players.find((p) => p.seat === "a");
    const theirs = viewA.body.players.find((p) => p.seat === "b");
    assert.deepEqual(mine.cards, ["As", "Ad"]);
    assert.equal(theirs.cards, null);
    assert.ok(viewA.body.hand.legal.raise);

    const spectator = await call(app.base, path);
    assert.ok(spectator.body.players.every((p) => p.cards === null));

    const wrongTurn = await call(app.base, `${path}/act`, { method: "POST", token: b, body: { action: "check" } });
    assert.equal(wrongTurn.status, 409);

    await call(app.base, `${path}/act`, { method: "POST", token: a, body: { action: "allin" } });
    const done = await call(app.base, `${path}/act`, { method: "POST", token: b, body: { action: "call" } });
    assert.equal(done.status, 200);
    assert.equal(done.body.table.phase, "resolved");
    assert.equal(done.body.result.youWon, false);
    assert.equal(done.body.result.claimCode, null);
    assert.deepEqual(done.body.lastHand.hole.b, ["7c", "2h"]);

    const winner = await call(app.base, path, { token: a });
    assert.equal(winner.body.result.youWon, true);
    assert.equal(winner.body.result.potUsd, "4.00");

    const claim = await claimTo(app.base, winner.body.result.claimCode);
    assert.equal(claim.status, "paid");
    assert.equal(claim.game, "poker");
    assert.equal(claim.potUsd, "4.00");
  } finally {
    await app.close();
  }
});

test("poker: a player who stalls past the clock is folded", async () => {
  const clock = { t: 1_000 };
  const app = await boot({ clock });
  try {
    const { id, a, b } = await seatTable(app);
    const path = `/api/poker/tables/${id}`;
    await call(app.base, `${path}/demo-pay`, { method: "POST", token: a });
    const started = await call(app.base, `${path}/demo-pay`, { method: "POST", token: b });
    assert.equal(started.body.table.phase, "playing");

    clock.t += 31_000;
    const view = await call(app.base, path, { token: b });
    assert.equal(view.body.lastHand.result.reason, "fold");
    assert.deepEqual(view.body.lastHand.result.winners, ["b"]);
    assert.equal(view.body.hand.number, 2);
  } finally {
    await app.close();
  }
});

test("game pages are served from their own folders", async () => {
  const app = await boot();
  try {
    const home = await fetch(`${app.base}/`);
    assert.equal(home.status, 200);
    const homeHtml = await home.text();
    assert.match(homeHtml, /Sample Arena/);
    assert.match(homeHtml, /Sample game for testing checkout/);
    assert.match(homeHtml, /Deposit to play Mines/);
    for (const path of ["/mines", "/poker", "/poker/table", "/plinko", "/chicken", "/games", "/fair", "/room"]) {
      const res = await fetch(`${app.base}${path}`, { redirect: "manual" });
      assert.equal(res.status, 302, path);
      assert.equal(res.headers.get("location"), "/");
    }
    const minesReturn = await fetch(`${app.base}/mines?id=m_keep`, { redirect: "manual" });
    assert.equal(minesReturn.headers.get("location"), "/?id=m_keep");
    const pokerReturn = await fetch(`${app.base}/poker?id=t_drop`, { redirect: "manual" });
    assert.equal(pokerReturn.headers.get("location"), "/");
    for (const path of ["/poker/table.js", "/mines/mines.js", "/plinko/plinko.js", "/plinko/physics.js", "/chicken/chicken.js"]) {
      const res = await fetch(`${app.base}${path}`);
      assert.equal(res.status, 200, path);
    }
    assert.equal((await fetch(`${app.base}/mines/engine.mjs`)).status, 404);
    const config = await call(app.base, "/api/config");
    assert.deepEqual(config.body.games.house.buyIns, ["1.00", "2.00"]);
    assert.equal(config.body.games.poker.buyInUsd, "2.00");

    await call(app.base, "/api/mines/sessions", { method: "POST", body: { name: "Ada" } });
    const summary = await fetch(`${app.base}/api/console/summary`, {
      headers: { Authorization: `Basic ${Buffer.from("arena:secret").toString("base64")}` },
    }).then((res) => res.json());
    assert.deepEqual(summary.games.map((game) => [game.game, game.count]), [
      ["poker", 0],
      ["mines", 1],
      ["plinko", 0],
      ["chicken", 0],
    ]);
  } finally {
    await app.close();
  }
});
