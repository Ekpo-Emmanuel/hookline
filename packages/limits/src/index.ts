/**
 * Rate limits as token buckets. The counters are in Redis, so that every process shares
 * them. While Redis cannot answer, each process keeps its own: requests are still
 * limited, more weakly, and never fail because of Redis. Nothing here has to survive.
 */
import { isIPv6 } from 'node:net';
import { Redis } from 'ioredis';

export interface Rule {
  /** The most that can be spent at once. */
  capacity: number;
  /** What comes back each second, up to the capacity. */
  perSecond: number;
}

/**
 * `take` spends one if there is one. `peek` only looks. `charge` spends one whether or
 * not there is one: for what is counted after it happened, such as a failed check.
 */
export type Mode = 'take' | 'peek' | 'charge';

export interface Decision {
  allowed: boolean;
  /** Whole seconds until one is available. 0 when allowed. */
  retryAfterSeconds: number;
}

const COMMAND_TIMEOUT_MS = 200;
const CLOSE_TIMEOUT_MS = 1000;
/** Callers choose some keys (their addresses), so the fallback's memory is capped. */
export const MAX_LOCAL_BUCKETS = 10_000;

// Redis's clock, so that processes with different clocks agree.
const SCRIPT = `
local capacity = tonumber(ARGV[1])
local rate = tonumber(ARGV[2])
local mode = ARGV[3]
local time = redis.call('TIME')
local now = time[1] * 1000 + time[2] / 1000
local stored = redis.call('HMGET', KEYS[1], 'tokens', 'at')
local tokens = tonumber(stored[1]) or capacity
local at = tonumber(stored[2]) or now
tokens = math.min(capacity, tokens + math.max(0, now - at) / 1000 * rate)
local allowed = tokens >= 1
if mode == 'charge' then
  tokens = math.max(0, tokens - 1)
elseif mode == 'take' and allowed then
  tokens = tokens - 1
end
if mode ~= 'peek' then
  redis.call('HSET', KEYS[1], 'tokens', tostring(tokens), 'at', tostring(now))
  redis.call('PEXPIRE', KEYS[1], math.ceil(capacity / rate * 1000) + 1000)
end
if allowed then return { 1, 0 } end
return { 0, math.ceil((1 - tokens) / rate) }
`;

/** The same arithmetic as the script, in memory. */
export function createLocalBuckets(now: () => number = Date.now) {
  const buckets = new Map<string, { tokens: number; at: number }>();
  return {
    check(key: string, { capacity, perSecond }: Rule, mode: Mode): Decision {
      const time = now();
      const stored = buckets.get(key);
      let tokens = stored
        ? Math.min(capacity, stored.tokens + (Math.max(0, time - stored.at) / 1000) * perSecond)
        : capacity;
      const allowed = tokens >= 1;
      if (mode === 'charge') tokens = Math.max(0, tokens - 1);
      else if (mode === 'take' && allowed) tokens -= 1;
      if (mode !== 'peek') {
        // Deleted first, so that the map's order is the order of last use.
        buckets.delete(key);
        buckets.set(key, { tokens, at: time });
        const [oldest] = buckets.keys();
        if (buckets.size > MAX_LOCAL_BUCKETS && oldest !== undefined) buckets.delete(oldest);
      }
      return {
        allowed,
        retryAfterSeconds: allowed ? 0 : Math.ceil((1 - tokens) / perSecond),
      };
    },
    get size() {
      return buckets.size;
    },
  };
}

export interface LimiterSettings {
  /** Without it, every count is the process's own. */
  redisUrl: string | undefined;
  prefix: string;
  /** How long Redis may take before a check is counted locally instead. */
  commandTimeoutMs?: number | undefined;
  /** Called when Redis cannot answer. It may be called often. */
  onError?: ((error: Error) => void) | undefined;
}

export function createRateLimiter({
  redisUrl,
  prefix,
  commandTimeoutMs = COMMAND_TIMEOUT_MS,
  onError,
}: LimiterSettings) {
  const local = createLocalBuckets();
  const redis =
    redisUrl === undefined
      ? undefined
      : new Redis(redisUrl, {
          enableOfflineQueue: false,
          maxRetriesPerRequest: 1,
          commandTimeout: commandTimeoutMs,
        });
  const report = (error: unknown) => {
    onError?.(error instanceof Error ? error : new Error('The rate limit check failed'));
  };
  redis?.on('error', report);

  return {
    /** Never rejects. */
    async check(name: string, key: string, rule: Rule, mode: Mode = 'take'): Promise<Decision> {
      const id = `${prefix}:limit:${name}:${key}`;
      if (redis?.status === 'ready') {
        try {
          const [allowed, retryAfterSeconds] = (await redis.eval(
            SCRIPT,
            1,
            id,
            rule.capacity,
            rule.perSecond,
            mode,
          )) as [number, number];
          return { allowed: allowed === 1, retryAfterSeconds };
        } catch (error) {
          report(error);
        }
      }
      return local.check(id, rule, mode);
    },

    /** Resolves false if Redis is not ready in time. Never rejects. */
    async waitUntilReady(timeoutMs: number): Promise<boolean> {
      const until = Date.now() + timeoutMs;
      while (redis?.status !== 'ready') {
        if (redis === undefined || Date.now() >= until) return false;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      return true;
    },

    async close(): Promise<void> {
      if (!redis) return;
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        redis.quit().catch(() => undefined),
        new Promise((resolve) => (timer = setTimeout(resolve, CLOSE_TIMEOUT_MS))),
      ]);
      clearTimeout(timer);
      redis.disconnect();
    },
  };
}

export type RateLimiter = ReturnType<typeof createRateLimiter>;

/**
 * What an address is counted as. One IPv6 customer usually holds a whole /64, so the
 * rest of the address is dropped.
 */
export function addressKey(address: string | undefined): string {
  if (!address) return 'unknown';
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  if (mapped) return mapped;
  if (!isIPv6(address)) return address;
  const [head = '', tail] = (address.split('%')[0] ?? '').toLowerCase().split('::');
  const left = head === '' ? [] : head.split(':');
  const right = tail === undefined || tail === '' ? [] : tail.split(':');
  const missing = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  const groups = [...left, ...Array<string>(missing).fill('0'), ...right];
  return `${groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ''))
    .join(':')}::/64`;
}
