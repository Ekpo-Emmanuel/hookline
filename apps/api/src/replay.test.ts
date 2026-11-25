import { randomUUID } from 'node:crypto';
import { deliveries, deliveryAttempts, destinations } from '@hookline/db';
import { DELIVERY_QUEUE_NAME, type DeliveryJob } from '@hookline/queue';
import { testRedisUrl } from '@hookline/queue/testing';
import { encryptSecret } from '@hookline/shared/secrets';
import { loadConfig } from '@hookline/worker/config';
import { startDeliveryRuntime } from '@hookline/worker/runtime';
import { startReceiver } from '@hookline/worker/testing';
import { Queue } from 'bullmq';
import { eq, sql } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApp } from './test-app.js';
import {
  createDelivery,
  createDestination,
  createSource,
  createWorkspace,
  type SeedDelivery,
} from './testing/seed.js';

let app: Awaited<ReturnType<typeof startTestApp>>;
let connection: Redis;
let inspector: Queue<DeliveryJob>;

beforeAll(async () => {
  app = await startTestApp();
  await app.queueReady();
  connection = new Redis(testRedisUrl(), { maxRetriesPerRequest: null });
  inspector = new Queue<DeliveryJob>(DELIVERY_QUEUE_NAME, {
    connection,
    prefix: app.config.queuePrefix,
  });
});

afterAll(async () => {
  await inspector.obliterate({ force: true });
  await inspector.close();
  connection.disconnect();
  await app.stop();
});

const pair = async () => ({
  sourceId: await createSource(app.db),
  destinationId: await createDestination(app.db),
});

const dead = (options: SeedDelivery) =>
  createDelivery(app.db, { status: 'dead', attemptCount: 12, ...options });

async function read(id: string) {
  const [row] = await app.db.select().from(deliveries).where(eq(deliveries.id, id));
  if (!row) throw new Error('Expected a delivery');
  return row;
}

const jobIds = async () => (await inspector.getJobs(['waiting', 'delayed'])).map((job) => job.id);

const replay = (id: string, body?: unknown) => app.admin('POST', `/deliveries/${id}/replay`, body);

interface Bulk {
  dryRun: boolean;
  deadBefore: string;
  matched?: number;
  replayed?: number;
  hasMore?: boolean;
}

async function bulk(body: unknown): Promise<Bulk> {
  const response = await app.admin('POST', '/deliveries/replay', body);
  expect(response.status, response.text).toBe(200);
  return response.body as Bulk;
}

/** How many of these deliveries have each replay count. */
async function replayCounts(ids: string[]) {
  const counts: Record<number, number> = {};
  for (const id of ids) {
    const { replayCount } = await read(id);
    counts[replayCount] = (counts[replayCount] ?? 0) + 1;
  }
  return counts;
}

const many = (length: number, options: SeedDelivery) =>
  Promise.all(Array.from({ length }, () => dead(options)));

describe('replaying one delivery', () => {
  it('makes it pending with a new budget, keeps the count and queues the next job', async () => {
    const id = await dead(await pair());
    await app.db.insert(deliveryAttempts).values({ deliveryId: id, attemptNumber: 12 });

    const response = await replay(id);

    expect(response.status, response.text).toBe(200);
    expect(response.body).toMatchObject({ id, status: 'pending', replayCount: 1, deadAt: null });
    const row = await read(id);
    expect(row).toMatchObject({
      status: 'pending',
      attemptCount: 12,
      attemptBudgetBase: 12,
      replayCount: 1,
      deadAt: null,
      deadReason: null,
      lockedUntil: null,
    });
    expect(row.nextAttemptAt).toEqual(row.replayedAt);
    expect(await jobIds()).toContain(`${id}_12`);
    // History is kept.
    const attempts = await app.db
      .select()
      .from(deliveryAttempts)
      .where(eq(deliveryAttempts.deliveryId, id));
    expect(attempts).toHaveLength(1);
  });

  it('succeeds exactly once under concurrent requests', async () => {
    const target = await pair();

    for (let round = 0; round < 5; round++) {
      const id = await dead(target);

      const statuses = (await Promise.all(Array.from({ length: 20 }, () => replay(id)))).map(
        (response) => response.status,
      );

      expect(statuses.filter((status) => status === 200)).toHaveLength(1);
      expect(statuses.filter((status) => status === 409)).toHaveLength(19);
      expect(await read(id)).toMatchObject({ replayCount: 1, attemptBudgetBase: 12 });
      expect((await jobIds()).filter((jobId) => jobId?.startsWith(id))).toEqual([`${id}_12`]);
    }
  });

  it.each(['pending', 'delivered'] as const)('refuses a %s delivery', async (status) => {
    const id = await createDelivery(app.db, { ...(await pair()), status });
    const before = await read(id);

    expect((await replay(id)).status).toBe(409);
    expect(await read(id)).toEqual(before);
  });

  it('refuses an old request once the delivery has run and died again', async () => {
    const id = await dead(await pair());
    expect((await replay(id, { expectedAttemptCount: 12 })).status).toBe(200);
    // It runs and dies again.
    await app.db
      .update(deliveries)
      .set({
        status: 'dead',
        attemptCount: 13,
        deadAt: sql`now()`,
        deadReason: 'attempts_exhausted',
        nextAttemptAt: null,
      })
      .where(eq(deliveries.id, id));

    expect((await replay(id, { expectedAttemptCount: 12 })).status).toBe(409);
    expect(await read(id)).toMatchObject({ status: 'dead', replayCount: 1 });
    expect((await replay(id, { expectedAttemptCount: 13 })).status).toBe(200);
  });

  it.each([{ expectedAttemptCount: -1 }, { expectedAttemptCount: '12' }, { force: true }])(
    'refuses the body %j',
    async (body) => {
      const id = await dead(await pair());

      expect((await replay(id, body)).status).toBe(400);
      expect((await read(id)).status).toBe('dead');
    },
  );

  it("returns 404 for an unknown or another workspace's delivery", async () => {
    const other = await createWorkspace(app.db);
    const theirs = await dead({
      sourceId: await createSource(app.db, other),
      destinationId: await createDestination(app.db, other),
    });

    expect((await replay(randomUUID())).status).toBe(404);
    expect((await replay(theirs)).status).toBe(404);
    expect((await read(theirs)).status).toBe('dead');
  });

  it('requires the admin key', async () => {
    const id = await dead(await pair());

    for (const path of [`/deliveries/${id}/replay`, '/deliveries/replay']) {
      expect((await app.admin('POST', path, {}, null)).status).toBe(401);
    }
    expect((await read(id)).status).toBe('dead');
  });

  it('is sent exactly once more by a real worker, with the same delivery ID', async () => {
    const receiver = await startReceiver();
    const sourceId = await createSource(app.db);
    const destinationId = await createDestination(app.db);
    await app.db
      .update(destinations)
      .set({
        url: receiver.url,
        signingSecretEncrypted: encryptSecret('hlsec_replay', app.config.secretEncryptionKey, {
          table: 'destinations',
          column: 'signing_secret_encrypted',
          rowId: destinationId,
        }),
      })
      .where(eq(destinations.id, destinationId));
    const id = await dead({ sourceId, destinationId });
    // The worker shares the API's database, queue and key. Nothing else may be due.
    await app.db
      .update(deliveries)
      .set({ nextAttemptAt: sql`now() + interval '1 day'` })
      .where(eq(deliveries.status, 'pending'));
    const worker = startDeliveryRuntime(
      loadConfig({
        DATABASE_URL: app.config.databaseUrl,
        REDIS_URL: testRedisUrl(),
        QUEUE_PREFIX: app.config.queuePrefix,
        SECRET_ENCRYPTION_KEY: app.config.secretEncryptionKey.toString('base64'),
        PUBLIC_BASE_URL: app.config.publicBaseUrl,
        NODE_ENV: 'test',
        DELIVERY_ALLOWED_PRIVATE_TARGETS: receiver.target,
        SWEEP_INTERVAL_MS: '50',
      }),
    );

    try {
      const responses = await Promise.all(Array.from({ length: 20 }, () => replay(id)));
      expect(responses.filter((response) => response.status === 200)).toHaveLength(1);

      const end = Date.now() + 30_000;
      while ((await read(id)).status !== 'delivered' && Date.now() < end) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      // Time for a duplicate to show up, with the sweeper running every 50 ms.
      await new Promise((resolve) => setTimeout(resolve, 500));

      expect(await read(id)).toMatchObject({ status: 'delivered', attemptCount: 13 });
      expect(receiver.requests.map((r) => r.headers['x-hookline-delivery-id'])).toEqual([id]);
    } finally {
      await worker.stop();
      await receiver.close();
    }
  }, 60_000);
});

describe('bulk replay', () => {
  it('replays only dead deliveries that match, up to the limit, oldest death first', async () => {
    const target = await pair();
    const other = await pair();
    const at = (day: number) => dead({ ...target, deadAt: `2026-01-0${String(day)}T00:00:00Z` });
    const [third, first, second] = [await at(3), await at(1), await at(2)];
    const delivered = await createDelivery(app.db, { ...target, status: 'delivered' });
    const elsewhere = await dead(other);

    const result = await bulk({ filter: { destinationId: target.destinationId }, limit: 2 });

    expect(result).toMatchObject({ replayed: 2, hasMore: true });
    expect(await replayCounts([first, second])).toEqual({ 1: 2 });
    expect(await replayCounts([third, delivered, elsewhere])).toEqual({ 0: 3 });
    expect(await jobIds()).toEqual(expect.arrayContaining([`${first}_12`, `${second}_12`]));
  });

  it('matches by source, event type and time of death', async () => {
    const target = await pair();
    const type = `bulk.${randomUUID()}`;
    const wanted = await dead({ ...target, eventType: type, deadAt: '2026-02-02T00:00:00Z' });
    const early = await dead({ ...target, eventType: type, deadAt: '2026-02-01T00:00:00Z' });
    const otherType = await dead({ ...target, deadAt: '2026-02-02T00:00:00Z' });

    const result = await bulk({
      filter: { sourceId: target.sourceId, eventType: type, deadFrom: '2026-02-02T00:00:00Z' },
    });

    expect(result).toMatchObject({ replayed: 1, hasMore: false });
    expect((await read(wanted)).replayCount).toBe(1);
    expect(await replayCounts([early, otherType])).toEqual({ 0: 2 });
  });

  it('only counts in a dry run', async () => {
    const target = await pair();
    const ids = await many(3, target);

    const result = await bulk({
      filter: { destinationId: target.destinationId },
      limit: 1,
      dryRun: true,
    });

    expect(result).toMatchObject({ dryRun: true, matched: 3 });
    expect(await replayCounts(ids)).toEqual({ 0: 3 });
  });

  it('gives concurrent requests different deliveries', async () => {
    const target = await pair();
    const ids = await many(100, target);

    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        bulk({ filter: { destinationId: target.destinationId }, limit: 20 }),
      ),
    );

    const total = results.reduce((sum, result) => sum + (result.replayed ?? 0), 0);
    expect(total).toBeLessThanOrEqual(100);
    const counts = await replayCounts(ids);
    expect(
      Object.keys(counts)
        .map(Number)
        .filter((n) => n > 1),
    ).toEqual([]);
    expect(counts[1]).toBe(total);
  });

  it('takes other rows instead of waiting for rows that are locked', async () => {
    const target = await pair();
    const ids = await many(10, target);
    let release: () => void = () => undefined;
    let locked: () => void = () => undefined;
    const isLocked = new Promise<void>((resolve) => (locked = resolve));
    const holder = app.db.transaction(async (tx) => {
      await tx.execute(sql`
        SELECT id FROM deliveries WHERE destination_id = ${target.destinationId}
        ORDER BY dead_at, id LIMIT 4 FOR UPDATE`);
      locked();
      await new Promise<void>((resolve) => (release = resolve));
    });
    await isLocked;

    try {
      const result = await bulk({ filter: { destinationId: target.destinationId }, limit: 10 });

      // The four locked rows still match, so there is more to do.
      expect(result).toMatchObject({ replayed: 6, hasMore: true });
    } finally {
      release();
      await holder;
    }
    expect(await replayCounts(ids)).toEqual({ 0: 4, 1: 6 });
  });

  it('does not replay a delivery that dies again while paging with the same cutoff', async () => {
    const target = await pair();
    const ids = await many(3, target);
    const filter = { destinationId: target.destinationId };
    const first = await bulk({ filter, limit: 2 });
    // The replayed ones fail at once and die again.
    await app.db
      .update(deliveries)
      .set({
        status: 'dead',
        deadAt: sql`clock_timestamp()`,
        deadReason: 'attempts_exhausted',
        nextAttemptAt: null,
      })
      .where(sql`destination_id = ${target.destinationId} AND status = 'pending'`);

    const second = await bulk({ filter, limit: 2, deadBefore: first.deadBefore });

    expect(second).toMatchObject({ replayed: 1, hasMore: false, deadBefore: first.deadBefore });
    expect(await replayCounts(ids)).toEqual({ 1: 3 });
  });

  it('never accepts a cutoff in the future', async () => {
    const result = await bulk({
      filter: { destinationId: randomUUID() },
      deadBefore: '2999-01-01T00:00:00.000000Z',
    });

    expect(new Date(result.deadBefore).getTime()).toBeLessThan(Date.now() + 5000);
  });

  it("leaves another workspace's deliveries alone", async () => {
    const other = await createWorkspace(app.db);
    const theirs = {
      sourceId: await createSource(app.db, other),
      destinationId: await createDestination(app.db, other),
    };
    const hidden = await dead(theirs);
    const mine = await pair();
    const mixed = [
      await dead({ sourceId: mine.sourceId, destinationId: theirs.destinationId }),
      await dead({ sourceId: theirs.sourceId, destinationId: mine.destinationId }),
    ];

    for (const filter of [{ destinationId: theirs.destinationId }, { sourceId: theirs.sourceId }]) {
      expect(await bulk({ filter })).toMatchObject({ replayed: 0, hasMore: false });
    }
    expect(await replayCounts([hidden, ...mixed])).toEqual({ 0: 3 });
  });

  it.each([
    ['no body', undefined],
    ['no filter', { limit: 10 }],
    ['an empty filter', { filter: {} }],
    ['a status in the filter', { filter: { status: 'dead' } }],
    ['a misspelled condition', { filter: { destination: 'x' } }],
    ['a limit over 1000', { filter: { eventType: 'x' }, limit: 1001 }],
    ['a limit of zero', { filter: { eventType: 'x' }, limit: 0 }],
    ['an inexact cutoff', { filter: { eventType: 'x' }, deadBefore: '2026-01-01T00:00:00Z' }],
  ])('refuses %s', async (_name, body) => {
    expect((await app.admin('POST', '/deliveries/replay', body)).status).toBe(400);
  });

  it('accepts the maximum of 1000', async () => {
    expect(await bulk({ filter: { destinationId: randomUUID() }, limit: 1000 })).toMatchObject({
      replayed: 0,
    });
  });
});
