import type { Context, Options } from "elysia-rate-limit";
import { redis } from "@/lib/core/redis";

/*
 * Each script runs as one step in Redis, so simultaneous requests cannot overwrite each other.
 * The expiry is set with the first request and later ones keep it, which gives a fixed window.
 */
const INCREMENT_SCRIPT = `
local count = redis.call("INCR", KEYS[1])
local ttl = redis.call("PTTL", KEYS[1])
if ttl < 0 then
  ttl = tonumber(ARGV[1])
  redis.call("PEXPIRE", KEYS[1], ttl)
end
return { count, ttl }
`;

const DECREMENT_SCRIPT = `
if tonumber(redis.call("GET", KEYS[1]) or "0") > 0 then
  redis.call("DECR", KEYS[1])
end
`;

/**
 * Redis-backed store for `elysia-rate-limit` (same semantics as DefaultContext).
 */
export class RedisRateLimitContext implements Context {
  private readonly namespace: string;
  private durationMs = 60_000;

  constructor(namespace: string) {
    this.namespace = namespace;
  }

  init(options: Omit<Options, "context">): void {
    this.durationMs = options.duration;
  }

  /** Not `erl:<namespace>:`, where older versions stored JSON that `INCR` cannot read. */
  private key(clientKey: string): string {
    return `erl:count:${this.namespace}:${clientKey}`;
  }

  async increment(clientKey: string): Promise<{ count: number; nextReset: Date }> {
    const [count, ttl] = (await redis.eval(
      INCREMENT_SCRIPT,
      1,
      this.key(clientKey),
      this.durationMs,
    )) as [number, number];
    return { count, nextReset: new Date(Date.now() + ttl) };
  }

  async decrement(clientKey: string): Promise<void> {
    await redis.eval(DECREMENT_SCRIPT, 1, this.key(clientKey));
  }

  async reset(clientKey?: string): Promise<void> {
    if (typeof clientKey === "string") {
      await redis.del(this.key(clientKey));
      return;
    }
    const pattern = `erl:count:${this.namespace}:*`;
    let cursor = "0";
    do {
      const [next, keys] = await redis.scan(cursor, "MATCH", pattern, "COUNT", "100");
      cursor = next;
      if (keys.length > 0) {
        await redis.del(...keys);
      }
    } while (cursor !== "0");
  }

  async kill(): Promise<void> {
    await this.reset();
  }
}
