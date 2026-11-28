import { randomBytes } from 'node:crypto';
import { Redis } from 'ioredis';
import { afterAll, describe, expect, it } from 'vitest';
import {
  addressKey,
  createLocalBuckets,
  createRateLimiter,
  MAX_LOCAL_BUCKETS,
  type RateLimiter,
} from './index.js';

const redisUrl = process.env['REDIS_URL'] ?? '';
const prefix = `hookline-test-${randomBytes(6).toString('hex')}`;
const open: RateLimiter[] = [];

async function limiter(url: string | undefined = redisUrl) {
  // Long, so that a busy test machine does not turn a shared count into a local one.
  const created = createRateLimiter({ redisUrl: url, prefix, commandTimeoutMs: 10_000 });
  open.push(created);
  if (url === redisUrl) expect(await created.waitUntilReady(5000)).toBe(true);
  return created;
}

afterAll(async () => {
  await Promise.all(open.map((one) => one.close()));
  const redis = new Redis(redisUrl);
  const keys = await redis.keys(`${prefix}:*`);
  if (keys.length > 0) await redis.del(...keys);
  await redis.quit();
});

/** So slow to refill that none comes back during a test. */
const slow = { capacity: 3, perSecond: 0.001 };
const fresh = () => randomBytes(6).toString('hex');

describe('in Redis', () => {
  it('allows the capacity, then refuses and says how long to wait', async () => {
    const one = await limiter();
    const key = fresh();
    const answers = [];
    for (let i = 0; i < 4; i++) answers.push(await one.check('n', key, slow));

    expect(answers.map((answer) => answer.allowed)).toEqual([true, true, true, false]);
    expect(answers[3]?.retryAfterSeconds).toBeGreaterThan(900);
  });

  it('is shared by processes, and exact when they ask together', async () => {
    const both = [await limiter(), await limiter()];
    const key = fresh();

    const answers = await Promise.all(
      Array.from({ length: 20 }, async (_, i) => both[i % 2]?.check('n', key, slow)),
    );

    expect(answers.filter((answer) => answer?.allowed)).toHaveLength(3);
  });

  it('refills over time', async () => {
    const one = await limiter();
    const key = fresh();
    const rule = { capacity: 1, perSecond: 20 };
    expect((await one.check('n', key, rule)).allowed).toBe(true);

    await new Promise((resolve) => setTimeout(resolve, 120));

    expect((await one.check('n', key, rule)).allowed).toBe(true);
  });

  it('looks without spending, and charges what already happened', async () => {
    const one = await limiter();
    const key = fresh();
    for (let i = 0; i < 10; i++)
      expect((await one.check('n', key, slow, 'peek')).allowed).toBe(true);
    for (let i = 0; i < 3; i++) await one.check('n', key, slow, 'charge');

    expect((await one.check('n', key, slow, 'peek')).allowed).toBe(false);
  });

  it('counts each name and key apart', async () => {
    const one = await limiter();
    const key = fresh();
    for (let i = 0; i < 3; i++) await one.check('n', key, slow);

    expect((await one.check('other', key, slow)).allowed).toBe(true);
    expect((await one.check('n', fresh(), slow)).allowed).toBe(true);
  });
});

describe('without Redis', () => {
  it('still limits, in the process, and answers quickly', async () => {
    // Nothing listens on port 1.
    const one = await limiter('redis://127.0.0.1:1');
    const started = Date.now();
    const answers = [];
    for (let i = 0; i < 4; i++) answers.push((await one.check('n', 'k', slow)).allowed);

    expect(answers).toEqual([true, true, true, false]);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('limits when no address is configured', async () => {
    const one = createRateLimiter({ redisUrl: undefined, prefix });
    for (let i = 0; i < 3; i++) await one.check('n', 'k', slow);

    expect((await one.check('n', 'k', slow)).allowed).toBe(false);
  });

  it('does not grow without bound, and drops the least recently used first', () => {
    const buckets = createLocalBuckets(() => 0);
    for (let i = 0; i < 3; i++) buckets.check('kept', slow, 'take');
    for (let i = 0; i < MAX_LOCAL_BUCKETS - 1; i++) buckets.check(`a${String(i)}`, slow, 'take');
    buckets.check('kept', slow, 'take');
    for (let i = 0; i < 100; i++) buckets.check(`b${String(i)}`, slow, 'take');

    expect(buckets.size).toBe(MAX_LOCAL_BUCKETS);
    expect(buckets.check('kept', slow, 'peek').allowed).toBe(false);
  });
});

describe('addressKey', () => {
  it.each([
    ['203.0.113.7', '203.0.113.7'],
    ['::ffff:203.0.113.7', '203.0.113.7'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::/64'],
    ['2001:0DB8:0001:0002::9', '2001:db8:1:2::/64'],
    ['2001:db8::1', '2001:db8:0:0::/64'],
    ['::1', '0:0:0:0::/64'],
    [undefined, 'unknown'],
  ])('counts %s as %s', (address, key) => {
    expect(addressKey(address)).toBe(key);
  });
});
