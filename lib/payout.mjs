import { centsToUsd, parseUsdLoose } from "./money.mjs";

const TERMINAL = new Set(["settled", "failed", "cancelled"]);

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function emit(log, message) {
  if (typeof log === "function") log(message);
  else if (typeof log?.error === "function") log.error(message);
}

export function apiError(res) {
  return res?.body?.error || res?.body?.message || `TokenPe returned ${res?.status ?? "no status"}.`;
}

export function createPortalSession({ client, email, password }) {
  let token = "";
  let pending = null;

  return {
    async get(force = false) {
      if (token && !force) return token;
      if (pending) return pending;
      pending = (async () => {
        const res = await client.portalLogin(email, password);
        if (!res.ok) throw new Error(apiError(res));
        const fresh = res.body?.token;
        if (!fresh) throw new Error("Merchant portal login returned no session token.");
        token = fresh;
        return token;
      })();
      try {
        return await pending;
      } finally {
        pending = null;
      }
    },
    clear() {
      token = "";
    },
  };
}

export function grossUpCents({ potCents, feeUsd, gasCostUsd }) {
  const fee = parseUsdLoose(feeUsd) ?? 0;
  const gas = parseUsdLoose(gasCostUsd) ?? 0;
  return potCents + fee + gas;
}

export function settleSimulated(claim, note) {
  const now = new Date().toISOString();
  claim.status = "paid";
  claim.simulated = true;
  claim.txHash = null;
  claim.notes = note;
  claim.paidAt = now;
  claim.updatedAt = now;
  claim.error = null;
  return claim;
}

function withdrawalBody(config, claim, amountUsd) {
  return {
    sourceAsset: config.payoutAsset,
    destChainId: claim.destChainId || config.payoutChainId,
    destAsset: claim.destAsset || config.payoutDestAsset,
    destAddress: claim.walletAddress,
    amount: amountUsd,
  };
}

async function withPortal(portal, fn) {
  let token = await portal.get();
  let res = await fn(token);
  if (res.status === 401) {
    portal.clear();
    token = await portal.get(true);
    res = await fn(token);
  }
  return res;
}

async function pollWithdrawal(client, id, config, sleep) {
  let last = null;
  for (let i = 0; i < config.payoutPollAttempts; i += 1) {
    const res = await client.getWithdrawal(id);
    if (res.ok && res.body?.withdrawal) {
      last = res.body.withdrawal;
      if (TERMINAL.has(last.status) || last.status === "pending_approval") return last;
    }
    await sleep(config.payoutPollMs);
  }
  return last;
}

async function quotePortal({ client, portal }, body) {
  const res = await withPortal(portal, (token) => client.portalQuote(token, body));
  if (!res.ok) throw new Error(apiError(res));
  const quote = res.body?.quote;
  if (!quote) throw new Error("TokenPe returned no withdrawal quote.");
  return quote;
}

async function runPortalPayout({ claim, config, client, portal, sleep }) {
  const potUsd = centsToUsd(claim.potCents);
  const first = await quotePortal({ client, portal }, withdrawalBody(config, claim, potUsd));

  const grossCents = grossUpCents({
    potCents: claim.potCents,
    feeUsd: first.feeUsd,
    gasCostUsd: first.gasCostUsd,
  });
  const grossUsd = centsToUsd(grossCents);

  const finalQuote =
    grossUsd === potUsd
      ? first
      : await quotePortal({ client, portal }, withdrawalBody(config, claim, grossUsd));

  const net = parseUsdLoose(finalQuote.netUsd);
  if (net !== claim.potCents) {
    throw new Error(`Quote nets ${finalQuote.netUsd || "?"}; the winner must receive ${potUsd}.`);
  }

  const available = parseUsdLoose(finalQuote.available);
  if (available !== null && available < grossCents) {
    throw new Error(
      `Merchant available balance is ${finalQuote.available}, below the ${grossUsd} withdrawal.`,
    );
  }

  const body = { ...withdrawalBody(config, claim, grossUsd), password: config.portalPassword };
  const res = await withPortal(portal, (token) =>
    client.portalCreateWithdrawal(token, body, claim.idempotencyKey || claim.id),
  );
  if (!res.ok) throw new Error(apiError(res));

  const created = res.body?.withdrawal;
  if (!created?.id) throw new Error("TokenPe returned no withdrawal.");

  const settled =
    TERMINAL.has(created.status) || created.status === "pending_approval"
      ? created
      : (await pollWithdrawal(client, created.id, config, sleep)) || created;

  return { withdrawal: settled, amountUsd: grossUsd };
}

async function runApiPayout({ claim, config, client, sleep }) {
  if (
    config.payoutAddress &&
    claim.walletAddress.toLowerCase() !== config.payoutAddress.toLowerCase()
  ) {
    throw new Error(
      `API payout mode can only send to the merchant's registered payout address (${config.payoutAddress}). Use PAYOUT_MODE=portal to pay the winner's own wallet.`,
    );
  }

  const potUsd = centsToUsd(claim.potCents);
  const body = withdrawalBody(config, claim, potUsd);

  let res = await client.quoteWithdrawal(body);
  if (!res.ok) throw new Error(apiError(res));
  const first = res.body?.quote || {};

  const grossCents = grossUpCents({
    potCents: claim.potCents,
    feeUsd: first.feeUsd,
    gasCostUsd: first.gasCostUsd,
  });
  const grossUsd = centsToUsd(grossCents);

  if (grossUsd !== potUsd) {
    res = await client.quoteWithdrawal(withdrawalBody(config, claim, grossUsd));
    if (!res.ok) throw new Error(apiError(res));
    const net = parseUsdLoose(res.body?.quote?.netUsd);
    if (net !== claim.potCents) {
      throw new Error(`Quote nets ${res.body?.quote?.netUsd || "?"}; the winner must receive ${potUsd}.`);
    }
  }

  const created = await client.createWithdrawal(withdrawalBody(config, claim, grossUsd), claim.idempotencyKey || claim.id);
  if (!created.ok) throw new Error(apiError(created));

  const withdrawal = created.body?.withdrawal;
  if (!withdrawal?.id) throw new Error("TokenPe returned no withdrawal.");

  const settled =
    TERMINAL.has(withdrawal.status) || withdrawal.status === "pending_approval"
      ? withdrawal
      : (await pollWithdrawal(client, withdrawal.id, config, sleep)) || withdrawal;

  return { withdrawal: settled, amountUsd: grossUsd };
}

// A withdrawal that failed before it broadcast cannot have moved funds, so a
// console retry may safely use a new idempotency key even when the API's error
// text does not say so.
async function retryIsSafe({ claim, config, client }) {
  if (claim.retrySafe) return true;
  if (config.payoutMode === "simulated" || !claim.withdrawalId) return false;
  const res = await client.getWithdrawal(claim.withdrawalId);
  const w = res?.ok ? res.body?.withdrawal : null;
  if (!w) return false;
  return (w.status === "failed" || w.status === "cancelled") && !w.txHash;
}

export async function executePayout({ claim, config, client, portal, log = () => {}, sleep = defaultSleep }) {
  claim.payoutMode = config.payoutMode;
  claim.amountRequestedUsd = centsToUsd(claim.potCents);
  claim.updatedAt = new Date().toISOString();

  if (config.payoutMode === "simulated") {
    claim.attempts ||= [];
    claim.attempts.push({ at: claim.updatedAt, mode: "simulated", status: "paid" });
    return settleSimulated(claim, "Simulated release. No funds moved.");
  }

  // A failed source transaction reverted atomically, so a retry with a new
  // idempotency key is safe. Any other failure keeps the original key so a
  // flow that may have moved funds cannot be paid twice.
  const previousAttempts = claim.attempts?.length || 0;
  const safe = await retryIsSafe({ claim, config, client });
  claim.idempotencyKey = safe && previousAttempts > 0 ? `${claim.id}-r${previousAttempts}` : claim.id;

  claim.status = "processing";
  claim.error = null;
  claim.attempts ||= [];
  claim.attempts.push({ at: claim.updatedAt, mode: config.payoutMode, status: "processing" });

  try {
    const result =
      config.payoutMode === "portal"
        ? await runPortalPayout({ claim, config, client, portal, sleep })
        : await runApiPayout({ claim, config, client, sleep });

    const w = result.withdrawal;
    claim.withdrawalId = w.id;
    claim.mode = w.mode || claim.mode || null;
    claim.flowId = w.withdrawFlowId || claim.flowId || null;
    claim.amountRequestedUsd = result.amountUsd;

    if (w.status === "settled") {
      claim.status = "paid";
      claim.txHash = w.txHash || null;
      claim.paidAt = new Date().toISOString();
    } else if (w.status === "failed" || w.status === "cancelled") {
      claim.status = "failed";
      claim.error = w.lastError || `Withdrawal ${w.status}.`;
    } else if (w.status === "pending_approval") {
      claim.status = "pending_approval";
      claim.notes = "Withdrawal needs platform approval before it settles.";
    } else {
      claim.status = "processing";
      claim.notes = `Withdrawal ${w.id} submitted; still processing.`;
    }

    const attempt = claim.attempts.at(-1);
    attempt.status = claim.status;
    attempt.withdrawalId = claim.withdrawalId;
  } catch (err) {
    claim.status = "failed";
    claim.error = err?.message || "The payout could not be completed.";
    const attempt = claim.attempts.at(-1);
    attempt.status = "failed";
    attempt.error = claim.error;
    emit(log, `arena: payout ${claim.id} failed: ${claim.error}`);
  }

  claim.updatedAt = new Date().toISOString();
  return claim;
}
