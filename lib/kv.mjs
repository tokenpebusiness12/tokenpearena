const DEFAULT_TTL_MS = 60_000;

export function createKv({ url, token, fetchImpl = globalThis.fetch }) {
  const base = String(url || "").replace(/\/+$/, "");
  const headers = { Authorization: `Bearer ${token}` };

  async function command(path, { method = "GET", body } = {}) {
    const res = await fetchImpl(`${base}${path}`, { method, headers, body });
    const text = await res.text();
    let parsed;
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      throw new Error(`KV returned a non-JSON response (${res.status}).`);
    }
    if (!res.ok || parsed.error) {
      throw new Error(parsed.error || `KV request failed (${res.status}).`);
    }
    return parsed.result;
  }

  return {
    get(key) {
      return command(`/get/${encodeURIComponent(key)}`);
    },
    set(key, value) {
      return command(`/set/${encodeURIComponent(key)}`, { method: "POST", body: value });
    },
    del(key) {
      return command(`/del/${encodeURIComponent(key)}`, { method: "POST" });
    },
    setNx(key, value, ttlMs = DEFAULT_TTL_MS) {
      return command(
        `/set/${encodeURIComponent(key)}/${encodeURIComponent(value)}?NX&PX=${ttlMs}`,
        { method: "POST" },
      );
    },
  };
}

export function kvFromEnv(env = process.env) {
  const url = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL;
  const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  return createKv({ url, token });
}
