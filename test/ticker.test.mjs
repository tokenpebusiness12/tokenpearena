import assert from "node:assert/strict";
import test from "node:test";
import { maskAddress, payoutFeed, txExplorerUrl } from "../lib/ticker.mjs";

test("addresses are shortened and never returned in full", () => {
  assert.equal(maskAddress("0x4a12abcd00000000000000000000000000009f"), "0x4a…9f");
  assert.equal(maskAddress("SoLaNaAddress1111111111111111111119f"), "SoLa…9f");
  assert.equal(maskAddress("short"), "");
});

test("explorer links follow the destination chain", () => {
  const hash = "0xabc1234567890abc1234567890abc1234567890a";
  assert.equal(
    txExplorerUrl({ txHash: hash, destChainId: "8453", destFamily: "EVM" }),
    `https://basescan.org/tx/${hash}`,
  );
  assert.equal(
    txExplorerUrl({ txHash: "5".repeat(40), destChainId: "101", destFamily: "SOL" }),
    `https://solscan.io/tx/${"5".repeat(40)}`,
  );
  assert.equal(txExplorerUrl({ txHash: "not a hash", destChainId: "8453" }), "");
});

test("the feed keeps the latest verified payouts and drops simulated ones", () => {
  const claims = {
    old: paid("c_old", "2026-11-30T10:00:00.000Z", { wallet: "0x1111111111111111111111111111111111111111" }),
    sim: paid("c_sim", "2026-11-30T12:00:00.000Z", { simulated: true }),
    pending: { ...paid("c_pend", "2026-11-30T12:05:00.000Z"), status: "pending" },
    nohash: { ...paid("c_none", "2026-11-30T12:06:00.000Z"), txHash: null },
    fresh: paid("c_new", "2026-11-30T12:07:00.000Z", {
      wallet: "0x4a12abcd00000000000000000000000000009f",
      chainId: "101",
      chain: "Solana",
      family: "SOL",
      hash: "5".repeat(44),
    }),
  };
  const feed = payoutFeed(claims);
  assert.deepEqual(
    feed.map((row) => row.id),
    ["c_new", "c_old"],
  );
  assert.equal(feed[0].address, "0x4a…9f");
  assert.equal(feed[0].chain, "Solana");
  assert.equal(feed[0].url, `https://solscan.io/tx/${"5".repeat(44)}`);
  assert.equal(JSON.stringify(feed).includes("1111111111111111"), false);
});

test("an empty feed shows fresh demo payouts", () => {
  const now = Date.parse("2026-11-30T12:00:00.000Z");
  const feed = payoutFeed({}, { now });
  assert.equal(feed.length, 8);
  assert.equal(feed[0].address, "0x4a…9f");
  assert.equal(feed[0].amountUsd, "4.00");
  assert.equal(feed[0].chain, "Solana");
  assert.equal(feed[0].url, "https://solscan.io");
  assert.equal(feed[0].demo, true);
  const age = now - Date.parse(feed[0].paidAt);
  assert.ok(age >= 10_000 && age < 3 * 60 * 1000);
});

function paid(id, paidAt, extra = {}) {
  return {
    id,
    status: "paid",
    simulated: extra.simulated || false,
    walletAddress: extra.wallet || "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    potUsd: "4.00",
    destChainId: extra.chainId || "8453",
    destChain: extra.chain || "Base",
    destFamily: extra.family || "EVM",
    txHash: extra.hash || "0xabc1234567890abc1234567890abc1234567890a",
    paidAt,
  };
}
