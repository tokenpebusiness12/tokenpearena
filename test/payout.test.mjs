import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadConfig } from "../lib/env.mjs";
import { centsToUsd, normalizeAmount, parseUsd, parseUsdLoose } from "../lib/money.mjs";
import { createPortalSession, grossUpCents, settleSimulated } from "../lib/payout.mjs";

test("money parsing is strict where it matters and loose for API values", () => {
  assert.equal(parseUsd("1.00"), 100);
  assert.equal(parseUsd("0.5"), 50);
  assert.equal(parseUsd("1.005"), null);
  assert.equal(parseUsd("-1.00"), null);
  assert.equal(parseUsdLoose("3.000000"), 300);
  assert.equal(parseUsdLoose("1.25"), 125);
  assert.equal(parseUsdLoose("abc"), null);
  assert.equal(centsToUsd(194), "1.94");
  assert.equal(centsToUsd(5), "0.05");
  assert.equal(normalizeAmount("1"), "1.00");
  assert.equal(normalizeAmount("0"), "0.00");
  assert.equal(normalizeAmount("x"), null);
});

test("the withdrawal is grossed up so the winner nets the pot", () => {
  assert.equal(grossUpCents({ potCents: 200, feeUsd: "0.10", gasCostUsd: "0.01" }), 211);
  assert.equal(grossUpCents({ potCents: 200, feeUsd: "0.00", gasCostUsd: "0.00" }), 200);
  assert.equal(grossUpCents({ potCents: 200 }), 200);
});

test("a simulated release marks the claim paid without a tx", () => {
  const claim = { id: "c_1", status: "processing", attempts: [] };
  settleSimulated(claim, "demo");
  assert.equal(claim.status, "paid");
  assert.equal(claim.simulated, true);
  assert.equal(claim.txHash, null);
  assert.equal(claim.notes, "demo");
  assert.ok(claim.paidAt);
});

test("portal sessions log in once and refresh on demand", async () => {
  let logins = 0;
  const client = {
    async portalLogin() {
      logins += 1;
      return { ok: true, body: { token: `ps_${logins}` } };
    },
  };
  const session = createPortalSession({ client, email: "a@b.c", password: "pw" });
  assert.equal(await session.get(), "ps_1");
  assert.equal(await session.get(), "ps_1");
  assert.equal(logins, 1);
  assert.equal(await session.get(true), "ps_2");
  assert.equal(logins, 2);
});

test("a failed portal login is surfaced", async () => {
  const client = {
    async portalLogin() {
      return { ok: false, status: 401, body: { error: "Invalid email or password." } };
    },
  };
  const session = createPortalSession({ client, email: "a@b.c", password: "wrong" });
  await assert.rejects(() => session.get(), /Invalid email or password/);
});

test("config resolves auto to simulated without portal credentials", () => {
  const dir = mkdtempSync(join(tmpdir(), "arena-env-"));
  try {
    const config = loadConfig(dir, {
      TOKENPE_API_KEY: "tk_test_x",
      PAYOUT_MODE: "auto",
      ENTRY_FEE_USD: "1.00",
    });
    assert.equal(config.payoutMode, "simulated");
    assert.equal(config.entryFeeUsd, "1.00");
    assert.equal(config.demoMode, true);
    assert.equal(config.operatorsUrl, "https://paygate-liart.vercel.app");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("config resolves auto to portal when credentials exist", () => {
  const dir = mkdtempSync(join(tmpdir(), "arena-env-"));
  try {
    const config = loadConfig(dir, {
      TOKENPE_API_KEY: "tk_test_x",
      PAYOUT_MODE: "auto",
      TOKENPE_PORTAL_EMAIL: "owner@arena.test",
      TOKENPE_PORTAL_PASSWORD: "secret",
    });
    assert.equal(config.payoutMode, "portal");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("config refuses an unusable payout mode", () => {
  const dir = mkdtempSync(join(tmpdir(), "arena-env-"));
  try {
    assert.throws(() => loadConfig(dir, { PAYOUT_MODE: "portal" }), /portal needs/);
    assert.throws(() => loadConfig(dir, { PAYOUT_MODE: "api" }), /PAYOUT_ADDRESS/);
    assert.throws(() => loadConfig(dir, { PAYOUT_MODE: "magic" }), /PAYOUT_MODE/);
    assert.throws(() => loadConfig(dir, { ENTRY_FEE_USD: "0.00" }), /ENTRY_FEE_USD/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
