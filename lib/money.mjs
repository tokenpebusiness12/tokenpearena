const STRICT = /^\d+(\.\d{1,2})?$/;
const LOOSE = /^\d+(\.\d+)?$/;

function toCents(s) {
  const [whole, frac = ""] = s.split(".");
  return Number(whole) * 100 + Number((frac + "00").slice(0, 2));
}

// Strict: exactly what we accept from config and our own UI.
export function parseUsd(value) {
  const s = String(value ?? "").trim();
  return STRICT.test(s) ? toCents(s) : null;
}

// Loose: API money fields can carry more decimals (e.g. "3.000000").
export function parseUsdLoose(value) {
  const s = String(value ?? "").trim();
  return LOOSE.test(s) ? toCents(s) : null;
}

export function centsToUsd(cents) {
  const n = Math.max(0, Math.round(Number(cents) || 0));
  return `${Math.floor(n / 100)}.${String(n % 100).padStart(2, "0")}`;
}

export function normalizeAmount(value) {
  const cents = parseUsd(value);
  return cents === null ? null : centsToUsd(cents);
}
