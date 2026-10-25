import { createServer } from "node:http";

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export async function startFake({
  feeUsd = "0.00",
  gasCostUsd = "0.00",
  availableUsd = "100.00",
  portalEmail = "owner@arena.test",
  portalPassword = "portal-pass",
  apiKey = "tk_test_fake",
  settleOnCreate = true,
} = {}) {
  let seq = 0;
  const payments = new Map();
  const withdrawals = new Map();
  const calls = { createPayment: 0, portalQuote: [], portalCreate: [], apiQuote: [], apiCreate: [] };

  function quoteFor(body) {
    const amount = Number(body.amount);
    const fee = Number(feeUsd);
    const gas = Number(gasCostUsd);
    const net = amount - fee - gas;
    return {
      sourceAsset: body.sourceAsset,
      sourceChainId: "84532",
      destChainId: body.destChainId || "84532",
      destAsset: body.destAsset || "base:usdc",
      destAddress: body.destAddress,
      mode: "flow",
      amount: amount.toFixed(2),
      amountUsd: amount.toFixed(2),
      feeUsd: fee.toFixed(2),
      gasCostUsd: gas.toFixed(2),
      netUsd: net.toFixed(2),
      netAmount: net.toFixed(6),
      requiresApproval: false,
      available: Number(availableUsd).toFixed(6),
    };
  }

  function settleWithdrawal(body, via) {
    const id = `wd_${++seq}`;
    const quote = quoteFor(body);
    const withdrawal = {
      id,
      sourceAsset: body.sourceAsset,
      sourceChainId: quote.sourceChainId,
      destChainId: quote.destChainId,
      destAsset: quote.destAsset,
      destAddress: body.destAddress,
      mode: "flow",
      amount: quote.amount,
      amountUsd: quote.amountUsd,
      feeUsd: quote.feeUsd,
      gasCostUsd: quote.gasCostUsd,
      netUsd: quote.netUsd,
      netAmount: quote.netAmount,
      status: settleOnCreate ? "settled" : "processing",
      txHash: settleOnCreate ? `0x${"ab".repeat(32)}` : null,
      withdrawFlowId: `flow_${seq}`,
      lastError: null,
      requestedVia: via,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    withdrawals.set(id, withdrawal);
    return withdrawal;
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://fake");
    const path = url.pathname;
    const auth = String(req.headers.authorization || "");

    if (req.method === "POST" && path === "/api/v1/payments") {
      const body = await readJson(req);
      const id = `pay_${++seq}`;
      const amount = Number(body.amount);
      const payment = {
        id,
        status: "awaiting_payment",
        amountUsd: amount.toFixed(2),
        merchantNetUsd: amount.toFixed(2),
        buyerTotalUsd: amount.toFixed(2),
        metadata: body.metadata || null,
        memo: body.memo || "",
        checkoutUrl: `http://checkout.test/pay/${id}`,
        createdAt: new Date().toISOString(),
      };
      payments.set(id, payment);
      calls.createPayment += 1;
      return json(res, 201, { payment });
    }

    if (req.method === "GET" && path === "/api/v1/payments") {
      return json(res, 200, {
        payments: [...payments.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
        nextCursor: null,
      });
    }

    const paymentMatch = path.match(/^\/api\/v1\/payments\/([^/]+)$/);
    if (req.method === "GET" && paymentMatch) {
      const payment = payments.get(decodeURIComponent(paymentMatch[1]));
      if (!payment) return json(res, 404, { error: "Payment not found." });
      return json(res, 200, { payment });
    }

    const checkoutPaymentMatch = path.match(/^\/api\/payments\/([^/]+)$/);
    if (req.method === "GET" && checkoutPaymentMatch) {
      const payment = payments.get(decodeURIComponent(checkoutPaymentMatch[1]));
      if (!payment) return json(res, 404, { error: "Payment not found." });
      return json(res, 200, { payment, features: {}, checkout: {} });
    }

    if (req.method === "GET" && path === "/api/v1/balance") {
      return json(res, 200, { totalUsd: availableUsd, availableUsd, balances: [] });
    }

    if (req.method === "POST" && path === "/api/portal/login") {
      const body = await readJson(req);
      if (body.email !== portalEmail || body.password !== portalPassword) {
        return json(res, 401, { error: "Invalid email or password." });
      }
      return json(res, 200, {
        token: "ps_fake",
        mustChangePassword: false,
        user: { email: portalEmail },
      });
    }

    if (req.method === "GET" && path === "/api/portal/payout-addresses") {
      if (auth !== "Bearer ps_fake") return json(res, 401, { error: "Sign in required." });
      return json(res, 200, {
        payoutAddresses: [],
        cooldownSeconds: 0,
        families: [
          { family: "EVM", label: "EVM" },
          { family: "SOL", label: "Solana" },
        ],
        destinations: {},
        withdrawTokens: [
          { id: "solana:usdc", chainId: "101", chain: "Solana", family: "SOL", symbol: "USDC" },
          { id: "solana:usdt", chainId: "101", chain: "Solana", family: "SOL", symbol: "USDT" },
          { id: "base:usdc", chainId: "8453", chain: "Base", family: "EVM", symbol: "USDC" },
          { id: "ethereum:usdc", chainId: "1", chain: "Ethereum", family: "EVM", symbol: "USDC" },
        ],
      });
    }

    if (req.method === "POST" && path === "/api/portal/withdrawals/quote") {
      if (auth !== "Bearer ps_fake") return json(res, 401, { error: "Sign in required." });
      const body = await readJson(req);
      calls.portalQuote.push(body);
      return json(res, 200, { quote: quoteFor(body) });
    }

    if (req.method === "POST" && path === "/api/portal/withdrawals") {
      if (auth !== "Bearer ps_fake") return json(res, 401, { error: "Sign in required." });
      const body = await readJson(req);
      if (body.password !== portalPassword) return json(res, 403, { error: "Password is incorrect." });
      const withdrawal = settleWithdrawal(body, "portal");
      calls.portalCreate.push({ body, idempotencyKey: req.headers["idempotency-key"] || null });
      return json(res, 201, { withdrawal });
    }

    if (req.method === "POST" && path === "/api/v1/withdrawals/quote") {
      if (auth !== `Bearer ${apiKey}`) return json(res, 401, { error: "Unauthorized." });
      const body = await readJson(req);
      calls.apiQuote.push(body);
      return json(res, 200, { quote: quoteFor(body) });
    }

    if (req.method === "POST" && path === "/api/v1/withdrawals") {
      if (auth !== `Bearer ${apiKey}`) return json(res, 401, { error: "Unauthorized." });
      const body = await readJson(req);
      const withdrawal = settleWithdrawal(body, "api");
      calls.apiCreate.push({ body, idempotencyKey: req.headers["idempotency-key"] || null });
      return json(res, 201, { withdrawal });
    }

    const withdrawalMatch = path.match(/^\/api\/v1\/withdrawals\/([^/]+)$/);
    if (req.method === "GET" && withdrawalMatch) {
      const withdrawal = withdrawals.get(decodeURIComponent(withdrawalMatch[1]));
      if (!withdrawal) return json(res, 404, { error: "Withdrawal not found." });
      return json(res, 200, { withdrawal });
    }

    return json(res, 404, { error: "Not found." });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  return {
    url: base,
    calls,
    payments,
    withdrawals,
    markPaid(id) {
      const payment = payments.get(id);
      if (!payment) throw new Error(`unknown payment ${id}`);
      payment.status = "paid";
      payment.txHash = `0x${"cd".repeat(32)}`;
      return payment;
    },
    settle(id) {
      const withdrawal = withdrawals.get(id);
      if (!withdrawal) throw new Error(`unknown withdrawal ${id}`);
      withdrawal.status = "settled";
      withdrawal.txHash = `0x${"ab".repeat(32)}`;
      withdrawal.updatedAt = new Date().toISOString();
      return withdrawal;
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
