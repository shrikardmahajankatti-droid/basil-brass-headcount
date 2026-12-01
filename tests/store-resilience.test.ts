/** Redis failures must become a JSON 503 after one retry, never a 500 or an HTML page (mocked Redis, no network). */
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET as getEvent } from "@/app/api/events/[runId]/route";
import { POST as createEvent } from "@/app/api/events/route";
import { GET as health } from "@/app/api/health/route";
import { RedisStore, setStoreForTests, StorageUnavailableError, type RedisLike } from "@/lib/store";
import { SAMPLE_EVENT, SAMPLE_GUESTS } from "@/lib/sample-data";

const BASE = "http://localhost";
const ctx = (runId: string) => ({ params: Promise.resolve({ runId }) });

/** A Redis double: an in-memory map plus a script of failures. */
function fakeRedis(failures: { times: number; mode: "throw" | "hang" } = { times: 0, mode: "throw" }) {
  const data = new Map<string, unknown>();
  const lists = new Map<string, unknown[]>();
  let left = failures.times;
  const calls: string[] = [];
  const op = <T>(name: string, fn: () => T): Promise<T> => {
    calls.push(name);
    if (left > 0) {
      left--;
      return failures.mode === "hang" ? new Promise<T>(() => {}) : Promise.reject(new TypeError("fetch failed"));
    }
    return Promise.resolve(fn());
  };
  const redis: RedisLike = {
    get: <T>(k: string) => op("get", () => (data.get(k) ?? null) as T | null),
    set: (k: string, v: unknown) => op("set", () => (data.set(k, v), "OK" as const)),
    incr: (k: string) => op("incr", () => {
      const n = Number(data.get(k) ?? 0) + 1;
      data.set(k, n);
      return n;
    }),
    rpush: (k: string, ...v: unknown[]) => op("rpush", () => {
      const l = [...(lists.get(k) ?? []), ...v];
      lists.set(k, l);
      return l.length;
    }),
    lrange: <T>(k: string) => op("lrange", () => (lists.get(k) ?? []) as T[]),
    expire: () => op("expire", () => 1 as const),
    eval: (_s: string, keys: string[], args: string[]) =>
      op("eval", () => {
        const cur = Math.max(Number(data.get(keys[0]) ?? 0), Number(args[0]));
        data.set(keys[0], cur);
        return cur;
      }),
  };
  return { redis, calls, data };
}

afterEach(() => {
  setStoreForTests(null);
  vi.restoreAllMocks();
});

const createSample = () =>
  createEvent(
    new Request(`${BASE}/api/events?speed=0`, {
      method: "POST",
      body: JSON.stringify({ guests: SAMPLE_GUESTS, event: SAMPLE_EVENT }),
      headers: { "content-type": "application/json" },
    }),
  );

describe("RedisStore resilience", () => {
  it("retries a failed Redis call once and succeeds", async () => {
    const f = fakeRedis({ times: 1, mode: "throw" });
    setStoreForTests(new RedisStore(f.redis, { timeoutMs: 50 }));
    const res = await createSample();
    expect(res.status).toBe(201);
    expect(f.calls.slice(0, 2)).toEqual(["set", "set"]); // the same call, retried
  });

  it("Redis down (every call fails, retry included) becomes a JSON 503, not a 500 or HTML", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const f = fakeRedis({ times: Infinity, mode: "throw" });
    setStoreForTests(new RedisStore(f.redis, { timeoutMs: 50 }));
    const res = await getEvent(new Request(`${BASE}/api/events/abc`), ctx("abc"));
    expect(res.status).toBe(503);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.json()).toEqual({ ok: false, error: "Storage temporarily unavailable" });
  });

  it("a hanging Redis times out, is retried once, then 503s", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const f = fakeRedis({ times: Infinity, mode: "hang" });
    setStoreForTests(new RedisStore(f.redis, { timeoutMs: 30 }));
    const res = await createSample();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, error: "Storage temporarily unavailable" });
  });

  it("a hanging call that recovers on retry still succeeds", async () => {
    const f = fakeRedis({ times: 1, mode: "hang" });
    setStoreForTests(new RedisStore(f.redis, { timeoutMs: 30 }));
    expect((await createSample()).status).toBe(201);
  });

  it("StorageUnavailableError is what the store throws after the retry", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const f = fakeRedis({ times: Infinity, mode: "throw" });
    const store = new RedisStore(f.redis, { timeoutMs: 50 });
    await expect(store.getRun("x")).rejects.toBeInstanceOf(StorageUnavailableError);
  });

  it("keeps the 14-day TTL on run keys", async () => {
    const f = fakeRedis();
    const sets: unknown[][] = [];
    const set = f.redis.set;
    f.redis.set = (...args: Parameters<typeof set>) => {
      sets.push(args);
      return set(...args);
    };
    setStoreForTests(new RedisStore(f.redis, { timeoutMs: 50 }));
    expect((await createSample()).status).toBe(201);
    expect(sets.length).toBeGreaterThan(0);
    for (const [, , opts] of sets) expect(opts).toEqual({ ex: 60 * 60 * 24 * 14 });
  });
});

describe("GET /api/health storage field", () => {
  it("reports redis when the store is Redis-backed", async () => {
    setStoreForTests(new RedisStore(fakeRedis().redis));
    expect(await (await health()).json()).toEqual({ ok: true, storage: "redis" });
  });
});

describe("production memory-store warning", () => {
  it("logs one loud error per instance when production runs on the in-memory store", async () => {
    const { warnIfMemoryInProduction } = await import("@/lib/store");
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    warnIfMemoryInProduction("memory", "preview");
    expect(err).not.toHaveBeenCalled();
    warnIfMemoryInProduction("redis", "production");
    expect(err).not.toHaveBeenCalled();
    warnIfMemoryInProduction("memory", "production");
    warnIfMemoryInProduction("memory", "production");
    expect(err).toHaveBeenCalledTimes(1);
    expect(String(err.mock.calls[0][0])).toMatch(/STORAGE NOT CONFIGURED/);
  });
});
