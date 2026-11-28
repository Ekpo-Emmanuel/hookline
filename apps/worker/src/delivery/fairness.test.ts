/**
 * Fairness between workspaces: the sweeper takes turns, a workspace has a limit on
 * attempts in progress, and one noisy workspace cannot starve another.
 */
import { deliveries, destinationCircuits, events, workspaces } from '@hookline/db';
import { createTestDatabase, type TestDatabase } from '@hookline/db/testing';
import { eq, inArray, type SQL, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDelivery, readAttempts, readDelivery } from '../testing/fixtures.js';
import { createWorkerEnvironment, pause, until } from '../testing/worker-env.js';
import { WORKSPACE_LIMIT } from './breaker-policy.js';
import { startDeliveryRuntime } from './delivery-runtime.js';
import {
  type AttemptResult,
  claimDelivery,
  finishSuccess,
  WORKSPACE_LOCK_WAIT_MS,
} from './delivery-store.js';
import { findOffers } from './offers.js';

type Db = TestDatabase['db'];

async function newWorkspace(db: Db): Promise<string> {
  const [row] = await db.insert(workspaces).values({ name: 'w' }).returning();
  return row?.id ?? '';
}

/** `count` due deliveries to one new destination of the workspace. */
async function destinationWith(
  db: Db,
  workspaceId: string,
  count: number,
  options: Parameters<typeof createDelivery>[1] = {},
) {
  const first = await createDelivery(db, { ...options, workspaceId });
  const { destinationId, eventId } = await readDelivery(db, first);
  if (count === 1) return { destinationId, ids: [first] };
  const [event] = await db.select().from(events).where(eq(events.id, eventId));
  if (!event) throw new Error('missing event');
  const copies = await db
    .insert(events)
    .values(
      Array.from({ length: count - 1 }, (_, i) => ({
        workspaceId,
        sourceId: event.sourceId,
        providerEventId: `${event.providerEventId}-${String(i)}`,
        eventType: event.eventType,
        rawBody: event.rawBody,
        headers: event.headers,
      })),
    )
    .returning({ id: events.id });
  const rest = await db
    .insert(deliveries)
    .values(copies.map((copy) => ({ workspaceId, eventId: copy.id, destinationId })))
    .returning({ id: deliveries.id });
  return { destinationId, ids: [first, ...rest.map((row) => row.id)] };
}

/** A workspace with several destinations, whose backlog is a day older than anything. */
async function noisyWorkspace(
  db: Db,
  destinations: number,
  each: number,
  options: Parameters<typeof createDelivery>[1] = {},
) {
  const workspaceId = await newWorkspace(db);
  const made = [];
  for (let i = 0; i < destinations; i++) {
    made.push(await destinationWith(db, workspaceId, each, options));
  }
  await db
    .update(deliveries)
    .set({ nextAttemptAt: sql`now() - interval '1 day'` })
    .where(eq(deliveries.workspaceId, workspaceId));
  return { workspaceId, destinations: made, ids: made.flatMap((one) => one.ids) };
}

const limits = { leaseMs: 60_000, maxAttempts: 12 };
const ok: AttemptResult = { outcome: 'success', responseStatus: 200, durationMs: 1 };

describe('claims and offers', () => {
  let database: TestDatabase;
  let db: Db;

  beforeEach(async () => {
    database = await createTestDatabase();
    db = database.db;
  });
  afterEach(async () => {
    await database.drop();
  });

  const offered = async (options: { limit: number; destinationId?: string }) =>
    (await findOffers(db, options)).map((offer) => offer.deliveryId);

  /** Claims `count` of the noisy workspace's deliveries, four from each destination. */
  async function occupy(noisy: Awaited<ReturnType<typeof noisyWorkspace>>, count: number) {
    const ids = noisy.destinations.flatMap((one) => one.ids.slice(0, 4)).slice(0, count);
    for (const id of ids) {
      expect((await claimDelivery(db, id, 0, limits)).kind).toBe('claimed');
    }
    return ids;
  }

  it("offer every workspace its first before any workspace's second", async () => {
    // Its backlog is the oldest, and alone it would fill every place.
    const noisy = await noisyWorkspace(db, 4, 20);
    const quiet = await destinationWith(db, await newWorkspace(db), 2);
    const other = await destinationWith(db, await newWorkspace(db), 2);

    const first = await offered({ limit: 3 });

    expect(first.filter((id) => noisy.ids.includes(id))).toHaveLength(1);
    expect(first).toEqual(expect.arrayContaining([quiet.ids[0], other.ids[0]]));
    const all = await offered({ limit: 1000 });
    expect(all.filter((id) => noisy.ids.includes(id))).toHaveLength(WORKSPACE_LIMIT);
    expect(all).toHaveLength(WORKSPACE_LIMIT + 4);
  });

  it('offer a workspace only its free slots, also in a follow-up', async () => {
    const noisy = await noisyWorkspace(db, 3, 8);
    const [, , third] = noisy.destinations;
    await occupy(noisy, 8);

    expect(await offered({ limit: 1000 })).toHaveLength(2);
    // The third destination has 5 slots of its own, but the workspace has 2.
    expect(await offered({ limit: 5, destinationId: third?.destinationId ?? '' })).toHaveLength(2);
  });

  it("count a paused destination's attempts that are still out", async () => {
    const noisy = await noisyWorkspace(db, 3, 8);
    await occupy(noisy, 8);
    await db
      .update(destinationCircuits)
      .set({ pausedAt: sql`now()` })
      .where(
        inArray(
          destinationCircuits.destinationId,
          noisy.destinations.slice(0, 2).map((one) => one.destinationId),
        ),
      );

    expect(await offered({ limit: 1000 })).toHaveLength(2);
  });

  it(`refuse a workspace's attempt number ${String(WORKSPACE_LIMIT + 1)}, using none up`, async () => {
    const noisy = await noisyWorkspace(db, 3, 8);
    const quiet = await destinationWith(db, await newWorkspace(db), 1);
    const claimed = await occupy(noisy, WORKSPACE_LIMIT);
    // Its destination has free slots, so only the workspace's limit can refuse.
    const waiting = noisy.destinations[2]?.ids[7] ?? '';

    expect(await claimDelivery(db, waiting, 0, limits)).toEqual({ kind: 'skipped' });

    expect((await readDelivery(db, waiting)).attemptCount).toBe(0);
    expect(await readAttempts(db, waiting)).toEqual([]);
    expect((await claimDelivery(db, quiet.ids[0] ?? '', 0, limits)).kind).toBe('claimed');
    // A finished attempt frees its slot.
    await finishSuccess(db, claimed[0] ?? '', 1, ok);
    expect((await claimDelivery(db, waiting, 0, limits)).kind).toBe('claimed');
  });

  it('never pass the limit, however many are made together', async () => {
    const noisy = await noisyWorkspace(db, 8, 5);
    const claimed = async (ids: string[]) =>
      (await Promise.all(ids.map((id) => claimDelivery(db, id, 0, limits)))).filter(
        (claim) => claim.kind === 'claimed',
      ).length;

    // Some may give up waiting for their turn, so this can be under the limit.
    let total = await claimed(noisy.ids);
    expect(total).toBeLessThanOrEqual(WORKSPACE_LIMIT);
    // Offered again one at a time, they fill the limit and no more.
    for (const id of noisy.ids) {
      if ((await readDelivery(db, id)).attemptCount === 0) total += await claimed([id]);
    }
    expect(total).toBe(WORKSPACE_LIMIT);
  });

  /** Holds a lock from another transaction while `work` runs. */
  async function whileHolding(lock: SQL, work: (release: () => void) => Promise<void>) {
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => (release = resolve));
    let held: () => void = () => undefined;
    const holding = new Promise<void>((resolve) => (held = resolve));
    const holder = db.transaction(async (tx) => {
      await tx.execute(lock);
      held();
      await released;
    });
    await holding;
    try {
      await work(release);
    } finally {
      release();
      await holder;
    }
  }

  it("give up waiting for their workspace's turn, using no attempt", async () => {
    const one = await destinationWith(db, await newWorkspace(db), 1);
    const [id = ''] = one.ids;
    const { workspaceId } = await readDelivery(db, id);

    await whileHolding(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${workspaceId}, 1))`,
      async () => {
        const started = Date.now();
        expect(await claimDelivery(db, id, 0, limits)).toEqual({ kind: 'skipped' });
        expect(Date.now() - started).toBeGreaterThanOrEqual(WORKSPACE_LOCK_WAIT_MS);
      },
    );

    expect((await readDelivery(db, id)).attemptCount).toBe(0);
    expect(await readAttempts(db, id)).toEqual([]);
    expect((await claimDelivery(db, id, 0, limits)).kind).toBe('claimed');
  });

  it("do not limit the wait for the destination's circuit", async () => {
    const one = await destinationWith(db, await newWorkspace(db), 1);
    const [id = ''] = one.ids;

    await whileHolding(
      sql`SELECT 1 FROM destination_circuits
          WHERE destination_id = ${one.destinationId} FOR NO KEY UPDATE`,
      async (release) => {
        const claim = claimDelivery(db, id, 0, limits);
        setTimeout(release, WORKSPACE_LOCK_WAIT_MS * 3);
        expect((await claim).kind).toBe('claimed');
      },
    );
  });

  it('free the slot of a lease that expired', async () => {
    const noisy = await noisyWorkspace(db, 3, 8);
    const claimed = await occupy(noisy, WORKSPACE_LIMIT);
    await db
      .update(deliveries)
      .set({
        lockedUntil: sql`now() - interval '1 second'`,
        nextAttemptAt: sql`now() - interval '1 second'`,
      })
      .where(eq(deliveries.id, claimed[0] ?? ''));

    const waiting = noisy.destinations[2]?.ids[7] ?? '';
    expect((await claimDelivery(db, waiting, 0, limits)).kind).toBe('claimed');
  });

  it('refuse a probe too while the workspace is at its limit', async () => {
    const noisy = await noisyWorkspace(db, 4, 8);
    await occupy(noisy, WORKSPACE_LIMIT);
    const broken = noisy.destinations[3];
    await db
      .update(destinationCircuits)
      .set({
        state: 'open',
        openedAt: sql`now() - interval '1 hour'`,
        cooldownMs: 30_000,
        nextProbeAt: sql`now() - interval '1 minute'`,
      })
      .where(eq(destinationCircuits.destinationId, broken?.destinationId ?? ''));

    expect(await claimDelivery(db, broken?.ids[0] ?? '', 0, limits)).toEqual({ kind: 'skipped' });
  });
});

/**
 * The whole runtime: one worker with 20 places, real Postgres and Redis. This shows that
 * a noisy workspace cannot occupy them all, not how long others wait behind a long
 * queue. The noisy
 * workspace's receiver never answers, so what it holds, it holds for the whole test.
 */
describe('a noisy workspace', () => {
  let env: Awaited<ReturnType<typeof createWorkerEnvironment>>;

  beforeEach(async () => {
    env = await createWorkerEnvironment();
  });
  afterEach(async () => {
    await env.close();
  });

  it('cannot take the places that another needs, with its jobs queued first', async () => {
    const held: string[] = [];
    env.receiver.respondWith((response, request) => {
      if (request.path === '/quiet') response.writeHead(200).end('ok');
      else held.push(request.path);
    });
    const send = { encryptionKey: env.encryptionKey };
    // 8 destinations may have 40 attempts in progress between them: twice the worker.
    const noisy = await noisyWorkspace(env.db, 8, 6, {
      ...send,
      url: `http://${env.receiver.target}/noisy`,
    });
    // So long that no noisy slot comes free during the test, however slow the machine.
    const config = env.config({
      DELIVERY_TIMEOUT_MS: '120000',
      DELIVERY_LEASE_MS: '300000',
      SHUTDOWN_GRACE_MS: '100',
    });
    const queue = await env.createQueue(config.queuePrefix);
    // As ingest does: every job at once, ahead of the quiet workspace's.
    // Destinations mixed, as events with several routes arrive. In one destination's
    // order, its lock alone would make the claims take turns.
    const mixed = Array.from({ length: 6 }, (_, i) =>
      noisy.destinations.map((one) => one.ids[i] ?? ''),
    ).flat();
    for (const deliveryId of mixed) await queue.enqueue({ deliveryId, attemptCount: 0 });
    const quiet = await destinationWith(env.db, await newWorkspace(env.db), 3, {
      ...send,
      url: `http://${env.receiver.target}/quiet`,
    });
    for (const deliveryId of quiet.ids) await queue.enqueue({ deliveryId, attemptCount: 0 });

    const runtime = startDeliveryRuntime(config);
    try {
      const delivered = async () =>
        (await Promise.all(quiet.ids.map((id) => readDelivery(env.db, id)))).every(
          (row) => row.status === 'delivered',
        );
      await until(delivered, 40_000);

      process.stdout.write(`fairness: ${String(held.length)} noisy attempts held at once\n`);
      expect(held.length).toBeLessThanOrEqual(WORKSPACE_LIMIT);
      // Jobs that gave up waiting for their turn are offered again by the sweeper, so
      // the workspace may fill its places a little later. It never gets more.
      await until(() => held.length >= WORKSPACE_LIMIT, 20_000);
      await pause(1000);
      expect(held).toHaveLength(WORKSPACE_LIMIT);
    } finally {
      await runtime.stop();
      await queue.close();
      await env.deleteQueueKeys(config.queuePrefix);
    }
  }, 90_000);
});
