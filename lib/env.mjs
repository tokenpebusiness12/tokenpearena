import { readFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeAmount } from "./money.mjs";

export function loadDotEnv(root) {
  let raw;
  try {
    raw = readFileSync(join(root, ".env"), "utf8");
  } catch {
    return;
  }
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 1) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    if (!(key in process.env)) process.env[key] = value;
  }
}

const MODES = new Set(["auto", "portal", "api", "simulated"]);

export function loadConfig(root, env = process.env) {
  loadDotEnv(root);

  const payoutModeRaw = (env.PAYOUT_MODE || "auto").trim().toLowerCase();
  if (!MODES.has(payoutModeRaw)) {
    throw new Error(`PAYOUT_MODE must be one of auto, portal, api, simulated (got ${payoutModeRaw}).`);
  }

  const portalEmail = (env.TOKENPE_PORTAL_EMAIL || "").trim();
  const portalPassword = (env.TOKENPE_PORTAL_PASSWORD || "").trim();
  const hasPortal = Boolean(portalEmail && portalPassword);

  let payoutMode = payoutModeRaw;
  if (payoutMode === "auto") payoutMode = hasPortal ? "portal" : "simulated";
  if (payoutMode === "portal" && !hasPortal) {
    throw new Error("PAYOUT_MODE=portal needs TOKENPE_PORTAL_EMAIL and TOKENPE_PORTAL_PASSWORD.");
  }
  if (payoutMode === "api" && !(env.PAYOUT_ADDRESS || "").trim()) {
    throw new Error("PAYOUT_MODE=api needs PAYOUT_ADDRESS (the merchant's saved payout address).");
  }

  const entryFeeUsd = normalizeAmount(env.ENTRY_FEE_USD || "2.00");
  if (entryFeeUsd === null || entryFeeUsd === "0.00") {
    throw new Error("ENTRY_FEE_USD must be a positive amount with at most two decimals.");
  }

  const pokerBuyInUsd = normalizeAmount(env.POKER_BUY_IN_USD || entryFeeUsd);
  if (pokerBuyInUsd === null || pokerBuyInUsd === "0.00") {
    throw new Error("POKER_BUY_IN_USD must be a positive amount with at most two decimals.");
  }

  const houseBuyIns = String(env.HOUSE_BUY_INS_USD || "1.00,2.00,5.00")
    .split(",")
    .map((value) => normalizeAmount(value.trim()));
  if (!houseBuyIns.length || houseBuyIns.some((value) => value === null || value === "0.00")) {
    throw new Error("HOUSE_BUY_INS_USD must be a comma-separated list of positive amounts.");
  }

  const houseMaxPayoutUsd = normalizeAmount(env.HOUSE_MAX_PAYOUT_USD || "25.00");
  if (houseMaxPayoutUsd === null || houseMaxPayoutUsd === "0.00") {
    throw new Error("HOUSE_MAX_PAYOUT_USD must be a positive amount with at most two decimals.");
  }

  const port = Number(env.ARENA_PORT || 4400);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("ARENA_PORT must be a valid TCP port.");
  }

  return {
    root,
    port,
    baseUrl: (env.ARENA_BASE_URL || "").replace(/\/+$/, ""),
    apiUrl: (env.TOKENPE_API_URL || "https://api.staging.tokenpe.com").replace(/\/+$/, ""),
    operatorsUrl: (env.TOKENPE_OPERATORS_URL || "https://paygate-liart.vercel.app").replace(/\/+$/, ""),
    apiKey: (env.TOKENPE_API_KEY || "").trim(),
    entryFeeUsd,
    demoMode: String(env.DEMO_MODE || "true").toLowerCase() !== "false",
    payoutMode,
    payoutAsset: (env.PAYOUT_ASSET || "base:usdc").trim(),
    payoutChainId: (env.PAYOUT_CHAIN_ID || "84532").trim(),
    payoutDestAsset: (env.PAYOUT_DEST_ASSET || "USDC").trim(),
    payoutAddress: (env.PAYOUT_ADDRESS || "").trim(),
    portalEmail,
    portalPassword,
    consoleUser: env.CONSOLE_USER || "arena",
    consolePassword: env.CONSOLE_PASSWORD || "change-me",
    claimTtlHours: Math.max(1, Number(env.CLAIM_TTL_HOURS || 24)),
    // Vercel's filesystem is read-only except /tmp, and /tmp does not survive a
    // cold start. Run the Node server on a real disk for a durable demo.
    stateFile:
      env.STATE_FILE ||
      (env.VERCEL ? "/tmp/tokenpe-arena-state.json" : join(root, "data", "state.json")),
    pokerBuyInUsd,
    pokerStartingChips: Math.max(100, Math.floor(Number(env.POKER_STARTING_CHIPS || 1000))),
    pokerHandsPerLevel: Math.max(1, Math.floor(Number(env.POKER_HANDS_PER_LEVEL || 6))),
    pokerActionSeconds: Math.max(10, Math.floor(Number(env.POKER_ACTION_SECONDS || 60))),
    houseBuyIns,
    houseMaxPayoutUsd,
    houseEdgeBps: Math.min(500, Math.max(0, Math.floor(Number(env.HOUSE_EDGE_BPS ?? 100)))),
    payoutPollMs: Math.max(5, Number(env.PAYOUT_POLL_MS || 1500)),
    payoutPollAttempts: Math.max(1, Number(env.PAYOUT_POLL_ATTEMPTS || 20)),
  };
}
