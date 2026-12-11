#!/usr/bin/env node
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./lib/app.mjs";
import { loadConfig } from "./lib/env.mjs";
import { kvFromEnv } from "./lib/kv.mjs";
import { createStore } from "./lib/store.mjs";
import { createVercelCacheKv } from "./lib/vercel-cache.mjs";
import { createTokenpe } from "./lib/tokenpe.mjs";

const ROOT = dirname(fileURLToPath(import.meta.url));

let config;
try {
  config = loadConfig(ROOT);
} catch (err) {
  console.error(`arena: ${err.message}`);
  process.exit(1);
}

const kv = kvFromEnv() || createVercelCacheKv();
const store = createStore(config.stateFile, { kv });
const client = createTokenpe({ apiUrl: config.apiUrl, apiKey: config.apiKey });
const { server } = createApp({
  config,
  store,
  client,
  publicDir: join(ROOT, "public"),
  viewsDir: join(ROOT, "views"),
});

// Vercel runs this file as a single Node function and tells the app which port
// to listen on. Locally ARENA_PORT (default 4400) is used.
const port = Number(process.env.PORT || config.port);

server.listen(port, () => {
  console.log(`TokenPe Arena   →  http://localhost:${port}`);
  console.log(`TokenPe API     →  ${config.apiUrl}`);
  console.log(`Merchant key    →  ${config.apiKey ? (config.apiKey.startsWith("tk_live_") ? "LIVE" : "test") : "MISSING"}`);
  console.log(`Entry fee       →  $${config.entryFeeUsd} per player (pot $${(Number(config.entryFeeUsd) * 2).toFixed(2)})`);
  console.log(`Payout mode     →  ${config.payoutMode}`);
  console.log(`State store     →  ${store.usingKv ? "Upstash KV" : "local file"}`);
  console.log(`Demo buttons    →  ${config.demoMode ? "on" : "off"}`);

  if (!config.apiKey) {
    console.log("\nNo TOKENPE_API_KEY set. Deposits will fail until you add a tk_test_ key to .env.\n");
  }
  if (config.payoutMode === "simulated") {
    console.log(
      "\nPayouts are simulated. Set TOKENPE_PORTAL_EMAIL and TOKENPE_PORTAL_PASSWORD (or PAYOUT_MODE)\n" +
        "to move real USDC from the merchant wallet.\n",
    );
  }
});

function shutdown() {
  store.flush();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
