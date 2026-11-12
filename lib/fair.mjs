import { createHash, createHmac, randomBytes } from "node:crypto";

export function sha256(value) {
  return createHash("sha256").update(String(value)).digest("hex");
}

// The server seed stays secret while the session is open; its hash is shown up
// front, and the seed is revealed when the session ends so every round can be
// recomputed by the player.
export function newSeed(clientSeed) {
  const serverSeed = randomBytes(32).toString("hex");
  const cleaned = String(clientSeed ?? "").replace(/[^\w-]/g, "").slice(0, 32);
  return {
    serverSeed,
    serverSeedHash: sha256(serverSeed),
    clientSeed: cleaned || randomBytes(8).toString("hex"),
  };
}

// Floats in [0, 1) from HMAC-SHA256(serverSeed, "clientSeed:nonce:block"),
// four bytes per float, eight floats per block.
export function fairFloats(seed, nonce, count) {
  const out = [];
  for (let block = 0; out.length < count; block += 1) {
    const digest = createHmac("sha256", seed.serverSeed)
      .update(`${seed.clientSeed}:${nonce}:${block}`)
      .digest();
    for (let i = 0; i < 32 && out.length < count; i += 4) {
      out.push(digest.readUInt32BE(i) / 2 ** 32);
    }
  }
  return out;
}
