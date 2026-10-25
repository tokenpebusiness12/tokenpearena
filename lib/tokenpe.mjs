const USER_AGENT = "tokenpe-arena/1.0";
const TIMEOUT_MS = 20000;

export function createTokenpe({ apiUrl, apiKey, fetchImpl = globalThis.fetch }) {
  async function request(path, { method = "GET", token, body, idempotencyKey } = {}) {
    const headers = { "User-Agent": USER_AGENT };
    const bearer = token || apiKey;
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;

    const res = await fetchImpl(`${apiUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    const text = await res.text();
    let parsed = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = { error: text.slice(0, 300) };
    }
    return { ok: res.ok, status: res.status, body: parsed };
  }

  return {
    configured: Boolean(apiKey),

    createPayment(input) {
      const { idempotencyKey, ...payload } = input;
      return request("/api/v1/payments", { method: "POST", body: payload, idempotencyKey });
    },

    getPayment(id) {
      return request(`/api/v1/payments/${encodeURIComponent(id)}`);
    },

    // The buyer-facing read self-syncs from Dynamic (throttled server-side),
    // which is what makes polling work while the Dynamic webhook is not pointed
    // at the API. The merchant read only returns the stored row.
    getCheckoutPayment(id) {
      return request(`/api/payments/${encodeURIComponent(id)}`);
    },

    listPayments(limit = 20) {
      return request(`/api/v1/payments?limit=${Math.max(1, Math.min(100, limit))}`);
    },

    getBalance() {
      return request("/api/v1/balance");
    },

    portalLogin(email, password) {
      return request("/api/portal/login", { method: "POST", body: { email, password } });
    },

    portalQuote(token, input) {
      return request("/api/portal/withdrawals/quote", { method: "POST", token, body: input });
    },

    portalCreateWithdrawal(token, input, idempotencyKey) {
      return request("/api/portal/withdrawals", { method: "POST", token, body: input, idempotencyKey });
    },

    listPortalWithdrawals(token, limit = 50) {
      return request(`/api/portal/withdrawals?limit=${limit}`, { token });
    },

    portalPayoutOptions(token) {
      return request("/api/portal/payout-addresses", { token });
    },

    quoteWithdrawal(input) {
      return request("/api/v1/withdrawals/quote", { method: "POST", body: input });
    },

    createWithdrawal(input, idempotencyKey) {
      return request("/api/v1/withdrawals", { method: "POST", body: input, idempotencyKey });
    },

    getWithdrawal(id) {
      return request(`/api/v1/withdrawals/${encodeURIComponent(id)}`);
    },
  };
}
