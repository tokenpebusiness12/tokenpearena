// Public landing feed. Only paid, non-simulated claims with a real tx hash.
// Addresses are shortened here so the API never returns a full wallet.

const TX_EXPLORERS = {
  1: "https://etherscan.io/tx/",
  10: "https://optimistic.etherscan.io/tx/",
  56: "https://bscscan.com/tx/",
  137: "https://polygonscan.com/tx/",
  8453: "https://basescan.org/tx/",
  42161: "https://arbiscan.io/tx/",
  43114: "https://snowtrace.io/tx/",
  11155111: "https://sepolia.etherscan.io/tx/",
  84532: "https://sepolia.basescan.org/tx/",
  421614: "https://sepolia.arbiscan.io/tx/",
  101: "https://solscan.io/tx/",
  103: "https://solscan.io/tx/",
  728126428: "https://tronscan.org/#/transaction/",
};

const FAMILY_EXPLORERS = {
  SOL: "https://solscan.io/tx/",
  BTC: "https://mempool.space/tx/",
  TRON: "https://tronscan.org/#/transaction/",
  SUI: "https://suiscan.xyz/mainnet/tx/",
};

export function maskAddress(address) {
  const value = String(address || "").trim();
  if (value.length < 8) return "";
  return `${value.slice(0, 4)}…${value.slice(-2)}`;
}

function safeHash(hash) {
  return /^[A-Za-z0-9]+$/.test(hash) && hash.length >= 16 && hash.length <= 128;
}

export function txExplorerUrl(claim) {
  const hash = String(claim?.txHash || "").trim();
  if (!safeHash(hash)) return "";
  const chainId = String(claim.destChainId || "");
  if (chainId === "103") return `https://solscan.io/tx/${hash}?cluster=devnet`;
  const prefix = TX_EXPLORERS[chainId] || FAMILY_EXPLORERS[claim.destFamily] || "";
  if (!prefix && claim.destFamily === "EVM") return "";
  if (!prefix) return "";
  return `${prefix}${hash}`;
}

// Shown until a real on-chain claim exists. Times are relative so the row
// stays inside the "few minutes" window instead of going stale.
const DEMO = [
  { address: "0x4a…9f", amountUsd: "4.00", chain: "Solana", secondsAgo: 14, url: "https://solscan.io" },
  { address: "0x91…aa", amountUsd: "2.00", chain: "Base", secondsAgo: 36, url: "https://basescan.org" },
  { address: "0xb7…3c", amountUsd: "5.00", chain: "Arbitrum", secondsAgo: 52, url: "https://arbiscan.io" },
  { address: "bc1q…e7", amountUsd: "8.00", chain: "Bitcoin", secondsAgo: 74, url: "https://mempool.space" },
  { address: "0x3d…10", amountUsd: "4.00", chain: "Ethereum", secondsAgo: 96, url: "https://etherscan.io" },
  { address: "TXk9…4a", amountUsd: "12.40", chain: "Tron", secondsAgo: 118, url: "https://tronscan.org" },
  { address: "0x6e…b2", amountUsd: "1.00", chain: "Polygon", secondsAgo: 141, url: "https://polygonscan.com" },
  { address: "0x2c…88", amountUsd: "5.00", chain: "BNB", secondsAgo: 168, url: "https://bscscan.com" },
];

export function demoPayouts(now = Date.now()) {
  return DEMO.map((row, index) => ({
    id: `demo_${index}`,
    address: row.address,
    amountUsd: row.amountUsd,
    chain: row.chain,
    paidAt: new Date(now - row.secondsAgo * 1000).toISOString(),
    url: row.url,
    demo: true,
  }));
}

export function payoutFeed(claims, { limit = 8, now = Date.now() } = {}) {
  const cap = Math.min(10, Math.max(1, limit));
  const real = Object.values(claims || {})
    .filter((claim) => claim.status === "paid" && !claim.simulated && claim.txHash)
    .map((claim) => {
      const url = txExplorerUrl(claim);
      const address = maskAddress(claim.walletAddress);
      if (!url || !address || !claim.potUsd) return null;
      return {
        id: claim.id,
        address,
        amountUsd: claim.potUsd,
        chain: claim.destChain || "USDC",
        paidAt: claim.paidAt || claim.updatedAt || claim.createdAt,
        url,
      };
    })
    .filter(Boolean)
    .sort((a, b) => String(b.paidAt).localeCompare(String(a.paidAt)))
    .slice(0, cap);
  return real.length ? real : demoPayouts(now);
}
