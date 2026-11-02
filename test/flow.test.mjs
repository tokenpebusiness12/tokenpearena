import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createApp } from "../lib/app.mjs";
import { createStore } from "../lib/store.mjs";
import { createTokenpe } from "../lib/tokenpe.mjs";
import { startFake } from "./fake-tokenpe.mjs";

const PUBLIC = fileURLToPath(new URL("../public/", import.meta.url));

async function boot({ fake, dir, mode = "simulated", demoMode = true, payoutAddress = "" }) {
  const config = {
    root: dir,
    port: 0,
    baseUrl: "",
    apiUrl: fake.url,
    apiKey: "tk_test_fake",
    entryFeeUsd: "1.00",
    demoMode,
    payoutMode: mode,
    payoutAsset: "base:usdc",
    payoutChainId: "84532",
    payoutDestAsset: "USDC",
    payoutAddress,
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
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    store,
    config,
    close: async () => {
      store.flush();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function call(base, path, { method = "GET", body, headers = {} } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = {};
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { error: text };
  }
  return { status: res.status, body: parsed };
}

async function waitForClaim(base, id) {
  for (let i = 0; i < 200; i += 1) {
    const res = await call(base, `/api/claims/${id}`);
    if (res.status === 200 && ["paid", "failed"].includes(res.body.claim.status)) {
      return res.body.claim;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("claim did not reach a terminal state");
}

async function setupGame(base, { deposit = "demo" } = {}) {
  const created = await call(base, "/api/rooms", { method: "POST", body: { name: "Ada" } });
  assert.equal(created.status, 201);

  const joined = await call(base, "/api/join", {
    method: "POST",
    body: { joinCode: created.body.joinCode, name: "Grace" },
  });
  assert.equal(joined.status, 200);

  const roomId = created.body.roomId;
  const tokenA = created.body.playerToken;
  const tokenB = joined.body.playerToken;

  if (deposit === "demo") {
    const payA = await call(base, "/api/demo/pay", { method: "POST", body: { roomId, playerToken: tokenA } });
    const payB = await call(base, "/api/demo/pay", { method: "POST", body: { roomId, playerToken: tokenB } });
    assert.equal(payA.status, 200);
    assert.equal(payB.status, 200);
  }

  return { roomId, tokenA, tokenB, joinCode: created.body.joinCode };
}

async function winningCode(base, roomId, tokenA, tokenB) {
  const before = await call(base, `/api/rooms/${roomId}`, {
    headers: { "X-Player-Token": tokenA },
  });
  assert.equal(before.status, 200);

  if (before.body.room.phase === "playing") {
    const pickA = await call(base, `/api/rooms/${roomId}/pick`, {
      method: "POST",
      body: { playerToken: tokenA, move: "rock" },
    });
    const pickB = await call(base, `/api/rooms/${roomId}/pick`, {
      method: "POST",
      body: { playerToken: tokenB, move: "scissors" },
    });
    assert.equal(pickA.status, 200);
    assert.equal(pickB.status, 200);
  }

  for (const token of [tokenA, tokenB]) {
    const view = await call(base, `/api/rooms/${roomId}`, {
      headers: { "X-Player-Token": token },
    });
    assert.equal(view.status, 200);
    assert.equal(view.body.room.phase, "resolved");
    if (view.body.result?.youWon) {
      assert.match(view.body.result.claimCode, /^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
      return view.body.result.claimCode;
    }
    assert.equal(view.body.result.claimCode, null);
  }
  throw new Error("room did not resolve a winner");
}

test("two real deposits, a win, a code and a portal payout", async () => {
  const fake = await startFake({ feeUsd: "0.10", gasCostUsd: "0.01" });
  const dir = mkdtempSync(join(tmpdir(), "arena-flow-"));
  const app = await boot({ fake, dir, mode: "portal" });

  try {
    const created = await call(app.base, "/api/rooms", { method: "POST", body: { name: "Ada" } });
    assert.equal(created.status, 201);
    const roomId = created.body.roomId;
    const tokenA = created.body.playerToken;

    const joined = await call(app.base, "/api/join", {
      method: "POST",
      body: { joinCode: created.body.joinCode, name: "Grace" },
    });
    const tokenB = joined.body.playerToken;

    const depA = await call(app.base, `/api/rooms/${roomId}/deposit`, {
      method: "POST",
      body: { playerToken: tokenA },
    });
    assert.equal(depA.status, 201);
    assert.match(depA.body.checkoutUrl, /checkout\.test/);

    const again = await call(app.base, `/api/rooms/${roomId}/deposit`, {
      method: "POST",
      body: { playerToken: tokenA },
    });
    assert.equal(again.status, 200);
    assert.equal(again.body.reused, true);

    const depB = await call(app.base, `/api/rooms/${roomId}/deposit`, {
      method: "POST",
      body: { playerToken: tokenB },
    });
    assert.equal(depB.status, 201);

    fake.markPaid(depA.body.paymentId);
    fake.markPaid(depB.body.paymentId);

    const funded = await call(app.base, `/api/rooms/${roomId}?token=${encodeURIComponent(tokenA)}`);
    assert.equal(funded.body.room.phase, "playing");
    assert.equal(funded.body.room.winnerSeat, null);
    assert.equal(funded.body.result, null);
    assert.equal(funded.body.pot.potUsd, "2.00");
    assert.equal(funded.body.pot.funded, 2);

    const code = await winningCode(app.base, roomId, tokenA, tokenB);

    const wallet = `0x${"12".repeat(20)}`;
    const claim = await call(app.base, "/api/claims", {
      method: "POST",
      body: { code, walletAddress: wallet },
    });
    assert.equal(claim.status, 200);

    const settled = await waitForClaim(app.base, claim.body.claimId);
    assert.equal(settled.status, "paid");
    assert.equal(settled.simulated, false);
    assert.ok(settled.txHash);
    assert.equal(settled.amountRequestedUsd, "2.11");

    assert.equal(fake.calls.portalCreate.length, 1);
    const sent = fake.calls.portalCreate[0];
    assert.equal(sent.body.amount, "2.11");
    assert.equal(sent.body.destAddress, wallet);
    assert.equal(sent.body.sourceAsset, "base:usdc");
    assert.equal(sent.body.destChainId, "84532");
    assert.equal(sent.body.password, "portal-pass");
    assert.equal(sent.idempotencyKey, settled.id);

    const reused = await call(app.base, "/api/claims", {
      method: "POST",
      body: { code, walletAddress: wallet },
    });
    assert.equal(reused.status, 409);
  } finally {
    await app.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("simulated mode completes the same flow without touching Tokenpe's money", async () => {
  const fake = await startFake();
  const dir = mkdtempSync(join(tmpdir(), "arena-flow-"));
  const app = await boot({ fake, dir, mode: "simulated" });

  try {
    const { roomId, tokenA, tokenB } = await setupGame(app.base);
    const code = await winningCode(app.base, roomId, tokenA, tokenB);

    const claim = await call(app.base, "/api/claims", {
      method: "POST",
      body: { code, walletAddress: `0x${"34".repeat(20)}` },
    });
    assert.equal(claim.status, 200);

    const settled = await waitForClaim(app.base, claim.body.claimId);
    assert.equal(settled.status, "paid");
    assert.equal(settled.simulated, true);
    assert.equal(settled.txHash, null);
    assert.equal(fake.calls.portalCreate.length, 0);
    assert.equal(fake.calls.apiCreate.length, 0);
  } finally {
    await app.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("both paid seats settle one winner via RPS", async () => {
  const fake = await startFake();
  const dir = mkdtempSync(join(tmpdir(), "arena-flow-"));
  const app = await boot({ fake, dir });

  try {
    const { roomId, tokenA, tokenB } = await setupGame(app.base);
    const code = await winningCode(app.base, roomId, tokenA, tokenB);
    assert.match(code, /^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
  } finally {
    await app.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("bad codes, bad addresses and duplicate seats are rejected", async () => {
  const fake = await startFake();
  const dir = mkdtempSync(join(tmpdir(), "arena-flow-"));
  const app = await boot({ fake, dir });

  try {
    const created = await call(app.base, "/api/rooms", { method: "POST", body: { name: "Ada" } });
    const roomId = created.body.roomId;

    const duplicate = await call(app.base, "/api/join", {
      method: "POST",
      body: { joinCode: created.body.joinCode, name: "Grace" },
    });
    assert.equal(duplicate.status, 200);
    const full = await call(app.base, "/api/join", {
      method: "POST",
      body: { joinCode: created.body.joinCode, name: "Third" },
    });
    assert.equal(full.status, 409);

    const unknownRoom = await call(app.base, "/api/rooms/r_nope?token=x");
    assert.equal(unknownRoom.status, 404);

    const notSeated = await call(app.base, `/api/rooms/${roomId}/pick`, {
      method: "POST",
      body: { playerToken: "nope", move: "rock" },
    });
    assert.equal(notSeated.status, 403);

    const badCode = await call(app.base, "/api/claims", {
      method: "POST",
      body: { code: "ZZZZ-ZZZZ", walletAddress: `0x${"56".repeat(20)}` },
    });
    assert.equal(badCode.status, 400);

    const badAddress = await call(app.base, "/api/claims", {
      method: "POST",
      body: { code: "ABCD-2345", walletAddress: "0xnope" },
    });
    assert.equal(badAddress.status, 400);

    const anonymous = await call(app.base, "/api/console/summary");
    assert.equal(anonymous.status, 401);

    const auth = `Basic ${Buffer.from("arena:secret").toString("base64")}`;
    const summary = await call(app.base, "/api/console/summary", { headers: { Authorization: auth } });
    assert.equal(summary.status, 200);
    assert.equal(summary.body.config.payoutMode, "simulated");
    assert.equal(summary.body.rooms.length, 1);

    const wrongPassword = `Basic ${Buffer.from("arena:nope").toString("base64")}`;
    const denied = await call(app.base, "/api/console/summary", {
      headers: { Authorization: wrongPassword },
    });
    assert.equal(denied.status, 401);

    const config = await call(app.base, "/api/config");
    assert.equal(config.status, 200);
    assert.equal(config.body.entryFeeUsd, "1.00");
    assert.equal(config.body.keyConfigured, true);

    const health = await call(app.base, "/healthz");
    assert.equal(health.body.ok, true);
  } finally {
    await app.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a payout shortfall fails with the real reason, not the logger", async () => {
  const fake = await startFake({ availableUsd: "1.00" });
  const dir = mkdtempSync(join(tmpdir(), "arena-flow-"));
  const app = await boot({ fake, dir, mode: "portal" });

  try {
    const { roomId, tokenA, tokenB } = await setupGame(app.base);


    const code = await winningCode(app.base, roomId, tokenA, tokenB);
    const wallet = `0x${"90".repeat(20)}`;

    const claim = await call(app.base, "/api/claims", {
      method: "POST",
      body: { code, walletAddress: wallet },
    });
    assert.equal(claim.status, 200);

    const again = await call(app.base, "/api/claims", {
      method: "POST",
      body: { code, walletAddress: wallet },
    });
    assert.equal(again.status, 409);

    const state = await call(app.base, `/api/claims/${claim.body.claimId}`);
    assert.equal(state.body.claim.status, "failed");
    assert.match(state.body.claim.error, /available balance is 1\.00/);
    assert.doesNotMatch(state.body.claim.error, /log is not a function/);
  } finally {
    await app.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the winner can pick any payout token the API supports", async () => {
  const fake = await startFake();
  const dir = mkdtempSync(join(tmpdir(), "arena-flow-"));
  const app = await boot({ fake, dir, mode: "portal" });

  try {
    const { roomId, tokenA, tokenB } = await setupGame(app.base);


    const code = await winningCode(app.base, roomId, tokenA, tokenB);

    const options = await call(app.base, "/api/payout-options");
    assert.equal(options.status, 200);
    assert.ok(options.body.options.some((option) => option.id === "ethereum:usdc"));
    assert.equal(options.body.sourceAsset, "base:usdc");

    const claim = await call(app.base, "/api/claims", {
      method: "POST",
      body: {
        code: code,
        walletAddress: `0x${"ab".repeat(20)}`,
        destChainId: "1",
        destAsset: "ethereum:usdc",
      },
    });
    assert.equal(claim.status, 200);

    const state = await call(app.base, `/api/claims/${claim.body.claimId}`);
    assert.equal(state.body.claim.status, "paid");
    assert.equal(state.body.claim.destChain, "Ethereum");
    assert.equal(state.body.claim.destSymbol, "USDC");

    const sent = fake.calls.portalCreate.at(-1).body;
    assert.equal(sent.destChainId, "1");
    assert.equal(sent.destAsset, "ethereum:usdc");
  } finally {
    await app.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a Solana address is accepted for a Solana token", async () => {
  const fake = await startFake();
  const dir = mkdtempSync(join(tmpdir(), "arena-flow-"));
  const app = await boot({ fake, dir, mode: "portal" });

  try {
    const { roomId, tokenA, tokenB } = await setupGame(app.base);


    const code = await winningCode(app.base, roomId, tokenA, tokenB);

    const solana = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
    const claim = await call(app.base, "/api/claims", {
      method: "POST",
      body: {
        code: code,
        walletAddress: solana,
        destChainId: "101",
        destAsset: "solana:usdc",
      },
    });
    assert.equal(claim.status, 200);

    const state = await call(app.base, `/api/claims/${claim.body.claimId}`);
    assert.equal(state.body.claim.status, "paid");
    assert.equal(state.body.claim.destChain, "Solana");

    const sent = fake.calls.portalCreate.at(-1).body;
    assert.equal(sent.destChainId, "101");
    assert.equal(sent.destAsset, "solana:usdc");
    assert.equal(sent.destAddress, solana);
  } finally {
    await app.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the claim rejects a wrong-family address or an unknown token", async () => {
  const fake = await startFake();
  const dir = mkdtempSync(join(tmpdir(), "arena-flow-"));
  const app = await boot({ fake, dir, mode: "portal" });

  try {
    const { roomId, tokenA, tokenB } = await setupGame(app.base);


    const code = await winningCode(app.base, roomId, tokenA, tokenB);
    const evm = `0x${"ab".repeat(20)}`;
    const solana = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";

    let res = await call(app.base, "/api/claims", {
      method: "POST",
      body: { code, walletAddress: evm, destChainId: "101", destAsset: "solana:usdc" },
    });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /Solana/);

    res = await call(app.base, "/api/claims", {
      method: "POST",
      body: { code, walletAddress: solana, destChainId: "1", destAsset: "ethereum:usdc" },
    });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /EVM/);

    res = await call(app.base, "/api/claims", {
      method: "POST",
      body: { code, walletAddress: evm, destChainId: "1", destAsset: "doge:usdc" },
    });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /supported payout/);

    // Validation failures must not consume the code.
    res = await call(app.base, "/api/claims", {
      method: "POST",
      body: { code, walletAddress: evm, destChainId: "8453", destAsset: "base:usdc" },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.status, "paid");
  } finally {
    await app.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("no winner is chosen before both entry fees are paid", async () => {
  const fake = await startFake();
  const dir = mkdtempSync(join(tmpdir(), "arena-flow-"));
  const app = await boot({ fake, dir });

  try {
    const created = await call(app.base, "/api/rooms", { method: "POST", body: { name: "Ada" } });
    const joined = await call(app.base, "/api/join", {
      method: "POST",
      body: { joinCode: created.body.joinCode, name: "Grace" },
    });
    const roomId = created.body.roomId;
    const tokenA = created.body.playerToken;
    const tokenB = joined.body.playerToken;

    let room = await call(app.base, `/api/rooms/${roomId}`, {
      headers: { "X-Player-Token": tokenA },
    });
    assert.equal(room.body.room.phase, "awaiting_deposits");
    assert.equal(room.body.room.winnerSeat, null);
    assert.equal(room.body.result, null);
    assert.equal(room.body.pot.funded, 0);

    await call(app.base, "/api/demo/pay", {
      method: "POST",
      body: { roomId, playerToken: tokenA },
    });
    room = await call(app.base, `/api/rooms/${roomId}`, {
      headers: { "X-Player-Token": tokenA },
    });
    assert.equal(room.body.room.phase, "awaiting_deposits");
    assert.equal(room.body.room.winnerSeat, null);
    assert.equal(room.body.result, null);
    assert.equal(room.body.pot.funded, 1);

    await call(app.base, "/api/demo/pay", {
      method: "POST",
      body: { roomId, playerToken: tokenB },
    });

    const a = await call(app.base, `/api/rooms/${roomId}`, {
      headers: { "X-Player-Token": tokenA },
    });
    const b = await call(app.base, `/api/rooms/${roomId}`, {
      headers: { "X-Player-Token": tokenB },
    });
    assert.equal(a.body.room.phase, "playing");
    assert.equal(b.body.room.phase, "playing");
    assert.equal(a.body.room.winnerSeat, null);
    assert.equal(b.body.room.winnerSeat, null);
    assert.equal(a.body.result, null);
    assert.equal(b.body.result, null);
  } finally {
    await app.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a failed source transaction retries with a new idempotency key", async () => {
  const fake = await startFake();
  const dir = mkdtempSync(join(tmpdir(), "arena-flow-"));
  const app = await boot({ fake, dir, mode: "portal" });

  try {
    const { roomId, tokenA, tokenB } = await setupGame(app.base);


    const code = await winningCode(app.base, roomId, tokenA, tokenB);
    const claim = await call(app.base, "/api/claims", {
      method: "POST",
      body: {
        code: code,
        walletAddress: `0x${"12".repeat(20)}`,
        destChainId: "8453",
        destAsset: "base:usdc",
      },
    });
    assert.equal(claim.status, 200);

    const record = app.store.state.claims[claim.body.claimId];
    record.status = "failed";
    record.error = `Withdraw flow failed (settlement failed). Source transaction 2Q72 failed; no funds moved.`;
    record.retrySafe = true;
    record.withdrawalId = "wd_old";
    record.txHash = null;
    record.paidAt = null;
    record.attempts = [{ at: new Date().toISOString(), mode: "portal", status: "failed" }];
    app.store.flush();

    const auth = `Basic ${Buffer.from("arena:secret").toString("base64")}`;
    const retried = await call(app.base, `/api/console/claims/${claim.body.claimId}/release`, {
      method: "POST",
      headers: { Authorization: auth },
    });
    assert.equal(retried.status, 200);
    assert.equal(retried.body.claim.status, "paid");
    assert.equal(fake.calls.portalCreate.at(-1).idempotencyKey, `${claim.body.claimId}-r1`);
  } finally {
    await app.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a failure before broadcast retries with a new idempotency key", async () => {
  const fake = await startFake();
  const dir = mkdtempSync(join(tmpdir(), "arena-flow-"));
  const app = await boot({ fake, dir, mode: "portal" });

  try {
    const { roomId, tokenA, tokenB } = await setupGame(app.base);

    const code = await winningCode(app.base, roomId, tokenA, tokenB);
    const claim = await call(app.base, "/api/claims", {
      method: "POST",
      body: {
        code: code,
        walletAddress: `0x${"34".repeat(20)}`,
        destChainId: "8453",
        destAsset: "base:usdc",
      },
    });
    assert.equal(claim.status, 200);

    fake.withdrawals.set("wd_unbroadcast", {
      id: "wd_unbroadcast",
      status: "failed",
      txHash: null,
      mode: "flow",
      lastError: "could not read the source balance: RPC unavailable",
    });

    const record = app.store.state.claims[claim.body.claimId];
    record.status = "failed";
    record.error = "could not read the source balance: RPC unavailable";
    record.retrySafe = false;
    record.withdrawalId = "wd_unbroadcast";
    record.txHash = null;
    record.paidAt = null;
    record.attempts = [{ at: new Date().toISOString(), mode: "portal", status: "failed" }];
    app.store.flush();

    const auth = `Basic ${Buffer.from("arena:secret").toString("base64")}`;
    const retried = await call(app.base, `/api/console/claims/${claim.body.claimId}/release`, {
      method: "POST",
      headers: { Authorization: auth },
    });
    assert.equal(retried.status, 200);
    assert.equal(retried.body.claim.status, "paid");
    assert.equal(fake.calls.portalCreate.at(-1).idempotencyKey, `${claim.body.claimId}-r1`);
  } finally {
    await app.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a delayed Dynamic flow settles through the claim poll", async () => {
  const fake = await startFake({ settleOnCreate: false });
  const dir = mkdtempSync(join(tmpdir(), "arena-flow-"));
  const app = await boot({ fake, dir, mode: "portal" });

  try {
    const { roomId, tokenA, tokenB } = await setupGame(app.base);


    const code = await winningCode(app.base, roomId, tokenA, tokenB);

    const created = await call(app.base, "/api/claims", {
      method: "POST",
      body: { code: code, walletAddress: `0x${"77".repeat(20)}` },
    });
    assert.equal(created.status, 200);

    const processing = await call(app.base, `/api/claims/${created.body.claimId}`);
    assert.equal(processing.body.claim.status, "processing");
    assert.equal(processing.body.claim.mode, "flow");
    assert.match(processing.body.claim.flowId, /^flow_/);
    assert.ok(processing.body.claim.withdrawalId);

    fake.settle(processing.body.claim.withdrawalId);

    const settled = await call(app.base, `/api/claims/${created.body.claimId}`);
    assert.equal(settled.body.claim.status, "paid");
    assert.ok(settled.body.claim.txHash);
    assert.equal(settled.body.claim.mode, "flow");
  } finally {
    await app.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("api payout mode grosses up and sends to the registered address", async () => {
  const fake = await startFake({ feeUsd: "0.20", gasCostUsd: "0.00" });
  const dir = mkdtempSync(join(tmpdir(), "arena-flow-"));
  const app = await boot({ fake, dir, mode: "api", payoutAddress: `0x${"78".repeat(20)}` });

  try {
    const { roomId, tokenA, tokenB } = await setupGame(app.base);

    const code = await winningCode(app.base, roomId, tokenA, tokenB);

    const wallet = `0x${"78".repeat(20)}`;
    const claim = await call(app.base, "/api/claims", {
      method: "POST",
      body: { code, walletAddress: wallet },
    });
    const settled = await waitForClaim(app.base, claim.body.claimId);

    assert.equal(settled.status, "paid");
    assert.equal(settled.payoutMode, "api");
    assert.equal(settled.amountRequestedUsd, "2.20");
    assert.equal(fake.calls.apiCreate.length, 1);
    assert.equal(fake.calls.apiCreate[0].body.destAddress, wallet);
  } finally {
    await app.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
