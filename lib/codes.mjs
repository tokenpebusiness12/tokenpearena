import { createHash, randomBytes as nodeRandomBytes, timingSafeEqual } from "node:crypto";

// Crockford-style alphabet: no I, L, O or U, so a code is safe to read aloud.
export const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function pick(bytes, count) {
  let out = "";
  for (let i = 0; i < count; i += 1) out += ALPHABET[bytes[i] % 32];
  return out;
}

export function generateCode(random = nodeRandomBytes) {
  const body = pick(random(8), 8);
  return `${body.slice(0, 4)}-${body.slice(4)}`;
}

export function generateJoinCode(random = nodeRandomBytes) {
  return pick(random(6), 6);
}

export function normalizeCode(raw) {
  const cleaned = String(raw ?? "")
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "")
    .replace(/[IL]/g, "1")
    .replace(/O/g, "0");
  if (cleaned.length !== 8) return null;
  for (const ch of cleaned) {
    if (!ALPHABET.includes(ch)) return null;
  }
  return `${cleaned.slice(0, 4)}-${cleaned.slice(4)}`;
}

export function hashCode(raw) {
  const normalized = normalizeCode(raw);
  if (!normalized) return null;
  return createHash("sha256").update(normalized).digest("hex");
}

export function verifyCode(raw, expectedHash) {
  const actualHash = hashCode(raw);
  if (!actualHash || !expectedHash) return false;
  const actual = Buffer.from(actualHash, "hex");
  const expected = Buffer.from(String(expectedHash), "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
