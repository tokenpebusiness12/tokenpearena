// Vercel runs more than one copy of this server. A table created on one copy
// has to be readable by the next request, which may land on another copy.
// Runtime Cache is shared inside a region. Outside Vercel, getCache keeps an
// in-memory fallback, so this adapter is only switched on when VERCEL is set.

const DAY_SECONDS = 60 * 60 * 24;

export function createVercelCacheKv() {
  if (!process.env.VERCEL) return null;

  let cache;
  async function client() {
    if (!cache) {
      const { getCache } = await import("@vercel/functions");
      cache = getCache({ namespace: "tokenpe-arena" });
    }
    return cache;
  }

  return {
    async get(key) {
      const value = await (await client()).get(key);
      if (value == null) return null;
      return typeof value === "string" ? value : JSON.stringify(value);
    },
    async set(key, value) {
      await (await client()).set(key, value, { ttl: DAY_SECONDS, name: key });
      return "OK";
    },
    async del(key) {
      await (await client()).delete(key);
      return 1;
    },
    async setNx(key, value, ttlMs = 60_000) {
      const current = await (await client()).get(key);
      if (current != null) return null;
      await (await client()).set(key, value, {
        ttl: Math.max(1, Math.ceil(ttlMs / 1000)),
        name: key,
      });
      return "OK";
    },
  };
}
