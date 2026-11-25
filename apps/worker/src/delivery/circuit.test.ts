/** The circuit breaker, probes, expiry and the concurrency limit, on real Postgres. */
import { deliveries, destinationCircuits, destinations, events } from '@hookline/db';
import { createTestDatabase, type TestDatabase } from '@hookline/db/testing';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDelivery, makeDue, readAttempts, readDelivery } from '../testing/fixtures.js';
import {
  type AttemptResult,
  claimDelivery,
  finishFailure,
  finishSuccess,
} from './delivery-store.js';
import { findOffers } from './offers.js';

let database: TestDatabase;
let db: TestDatabase['db'];

beforeAll(async () => {
  database = await createTestDatabase();
  db = database.db;
});

afterAll(async () => {
  await database.drop();
});

const limits = { leaseMs: 60_000, maxAttempts: 12 };
const ok: AttemptResult = { outcome: 'success', responseStatus: 200, durationMs: 1 };
const http = (status: number): AttemptResult => ({
  outcome: 'http_error',
  responseStatus: status,
  durationMs: 1,
});
const down = http(500);
const next = { delayMs: 0, maxAttempts: 12 };

/** One destination with `count` due deliveries. */
async function destinationWith(count: number) {
  const first = await createDelivery(db);
  const { destinationId, eventId } = await readDelivery(db, first);
  const [event] = await db.select().from(events).where(eq(events.id, eventId));
  if (!event) throw new Error('missing event');
  const ids = [first];
  for (let i = 1; i < count; i++) {
    const [copy] = await db
      .insert(events)
      .values({
        sourceId: event.sourceId,
        providerEventId: `${event.providerEventId}-${String(i)}`,
        eventType: event.eventType,
        rawBody: event.rawBody,
        headers: {},
      })
      .returning();
    const [delivery] = await db
      .insert(deliveries)
      .values({ eventId: copy?.id ?? '', destinationId })
      .returning();
    ids.push(delivery?.id ?? '');
  }
  return { destinationId, ids: ids as [string, ...string[]] };
}

async function circuit(destinationId: string) {
  const [row] = await db
    .select()
    .from(destinationCircuits)
    .where(eq(destinationCircuits.destinationId, destinationId));
  if (!row) throw new Error('missing circuit');
  return row;
}

const countOf = async (id: string) => (await readDelivery(db, id)).attemptCount;

/** Claims the delivery, which must succeed. */
async function claim(id: string) {
  await makeDue(db, id);
  const result = await claimDelivery(db, id, await countOf(id), limits);
  if (result.kind !== 'claimed') throw new Error(`not claimed: ${result.kind}`);
  return result.delivery;
}

const tryClaim = async (id: string) => claimDelivery(db, id, await countOf(id), limits);

/** One claimed attempt that ends in `result`. */
async function attempt(id: string, result: AttemptResult, options = next) {
  const claimed = await claim(id);
  return result.outcome === 'success'
    ? finishSuccess(db, id, claimed.attemptNumber, result)
    : finishFailure(db, id, claimed.attemptNumber, result, options);
}

async function fail(id: string, times: number, result = down) {
  for (let i = 0; i < times; i++) await attempt(id, result);
}

/** An open circuit whose cooldown has passed. */
async function opened(count: number) {
  const target = await destinationWith(count);
  await fail(target.ids[0], 5);
  await endCooldown(target.destinationId);
  return target;
}

const endCooldown = (destinationId: string) =>
  db
    .update(destinationCircuits)
    .set({ nextProbeAt: sql`now() - interval '1 second'` })
    .where(eq(destinationCircuits.destinationId, destinationId));

const secondsUntil = (time: Date | null) => ((time?.getTime() ?? 0) - Date.now()) / 1000;

describe('opening', () => {
  it('happens on the fifth counted failure in a row, not the fourth', async () => {
    const { destinationId, ids } = await destinationWith(1);

    await fail(ids[0], 4);
    expect(await circuit(destinationId)).toMatchObject({
      state: 'closed',
      consecutiveFailures: 4,
    });
    await fail(ids[0], 1);

    const open = await circuit(destinationId);
    expect(open).toMatchObject({ state: 'open', cooldownMs: 30_000 });
    expect(secondsUntil(open.nextProbeAt)).toBeGreaterThan(25);
    expect(secondsUntil(open.nextProbeAt)).toBeLessThan(35);
  });

  it('counts failures of different deliveries of one destination together', async () => {
    const { destinationId, ids } = await destinationWith(5);

    for (const id of ids) await attempt(id, down);

    expect((await circuit(destinationId)).state).toBe('open');
  });

  it('starts the count again after a success', async () => {
    const { destinationId, ids } = await destinationWith(2);
    await fail(ids[0], 4);
    await attempt(ids[1] ?? '', ok);

    await fail(ids[0], 4);

    expect((await circuit(destinationId)).state).toBe('closed');
  });

  it('starts the count again after a gap of more than 10 minutes', async () => {
    const { destinationId, ids } = await destinationWith(1);
    await fail(ids[0], 4);
    await db
      .update(destinationCircuits)
      .set({ lastFailureAt: sql`now() - interval '11 minutes'` })
      .where(eq(destinationCircuits.destinationId, destinationId));

    await fail(ids[0], 1);

    expect(await circuit(destinationId)).toMatchObject({
      state: 'closed',
      consecutiveFailures: 1,
    });
  });

  it.each([
    ['a neutral answer', http(422)],
    ['an internal error', { outcome: 'internal_error' as const, durationMs: 1 }],
  ])('is not moved by %s, which neither counts nor resets', async (_name, result) => {
    const { destinationId, ids } = await destinationWith(1);
    await fail(ids[0], 4);

    await fail(ids[0], 1, result);

    expect(await circuit(destinationId)).toMatchObject({
      state: 'closed',
      consecutiveFailures: 4,
    });
  });

  it('waits as long as a longer Retry-After asks', async () => {
    const { destinationId, ids } = await destinationWith(1);
    await fail(ids[0], 4);

    await attempt(ids[0], http(503), { ...next, retryAfterMs: 3_600_000 } as typeof next);

    expect(secondsUntil((await circuit(destinationId)).nextProbeAt)).toBeGreaterThan(3500);
  });

  it('ignores a stale failure', async () => {
    const { destinationId, ids } = await destinationWith(1);
    await fail(ids[0], 4);
    const old = await claim(ids[0]);
    await claim(ids[0]);

    expect(await finishFailure(db, ids[0], old.attemptNumber, down, next)).toEqual({
      kind: 'stale',
    });

    expect((await circuit(destinationId)).consecutiveFailures).toBe(4);
  });
});

describe('while open', () => {
  it('refuses claims and uses no attempt, and leaves the delivery due', async () => {
    const { destinationId, ids } = await destinationWith(3);
    await fail(ids[0], 5);
    const waiting = ids[1] ?? '';
    const before = await readDelivery(db, waiting);

    for (let i = 0; i < 5; i++) expect(await tryClaim(waiting)).toEqual({ kind: 'skipped' });

    expect(await readDelivery(db, waiting)).toEqual(before);
    expect(await readAttempts(db, waiting)).toEqual([]);
    expect((await circuit(destinationId)).state).toBe('open');
  });

  it('is closed by a success from an attempt that was already out', async () => {
    const { destinationId, ids } = await destinationWith(2);
    const early = await claim(ids[1] ?? '');
    await fail(ids[0], 5);

    await finishSuccess(db, ids[1] ?? '', early.attemptNumber, ok);

    expect(await circuit(destinationId)).toMatchObject({
      state: 'closed',
      consecutiveFailures: 0,
    });
  });

  it('is not extended by other failures that were already out', async () => {
    const { destinationId, ids } = await destinationWith(2);
    const early = await claim(ids[1] ?? '');
    await fail(ids[0], 5);
    const before = await circuit(destinationId);

    await finishFailure(db, ids[1] ?? '', early.attemptNumber, down, next);

    expect(await circuit(destinationId)).toEqual(before);
  });
});

describe('probing', () => {
  it('elects exactly one of many concurrent claims', async () => {
    for (let round = 0; round < 5; round++) {
      const { destinationId, ids } = await opened(8);
      for (const id of ids) await makeDue(db, id);

      const results = await Promise.all(ids.map((id) => tryClaim(id)));

      const claimed = results.filter((result) => result.kind === 'claimed');
      expect(claimed).toHaveLength(1);
      expect(claimed[0]).toMatchObject({ delivery: { isProbe: true } });
      expect((await circuit(destinationId)).state).toBe('half_open');
    }
  });

  it('closes the circuit when the probe succeeds, and everything may flow again', async () => {
    const { destinationId, ids } = await opened(3);
    const probe = await claim(ids[1] ?? '');
    expect(await tryClaim(ids[2] ?? '')).toEqual({ kind: 'skipped' });

    await finishSuccess(db, ids[1] ?? '', probe.attemptNumber, ok);

    expect(await circuit(destinationId)).toMatchObject({ state: 'closed', cooldownMs: null });
    expect(await tryClaim(ids[2] ?? '')).toMatchObject({
      kind: 'claimed',
      delivery: { isProbe: false },
    });
  });

  it('reopens with double the cooldown when the probe fails', async () => {
    const { destinationId, ids } = await opened(2);
    const cooldowns: (number | null)[] = [];

    for (let i = 0; i < 3; i++) {
      await attempt(ids[1] ?? '', down);
      cooldowns.push((await circuit(destinationId)).cooldownMs);
      await endCooldown(destinationId);
    }

    expect(cooldowns).toEqual([60_000, 120_000, 240_000]);
  });

  it.each([400, 413, 415, 422])('closes the circuit on a %i answer', async (status) => {
    const { destinationId, ids } = await opened(2);

    await attempt(ids[1] ?? '', http(status));

    expect((await circuit(destinationId)).state).toBe('closed');
    // An ordinary failed attempt, so it uses the budget.
    expect((await readDelivery(db, ids[1] ?? '')).attemptBudgetBase).toBe(0);
  });

  it.each(['internal_error', 'aborted'] as const)(
    'reopens without a longer cooldown after %s',
    async (outcome) => {
      const { destinationId, ids } = await opened(2);

      await attempt(ids[1] ?? '', { outcome, durationMs: 1 });

      expect(await circuit(destinationId)).toMatchObject({ state: 'open', cooldownMs: 30_000 });
      expect((await readDelivery(db, ids[1] ?? '')).attemptBudgetBase).toBe(1);
    },
  );

  it('is replaced after it expires, when its worker never reported', async () => {
    const { destinationId, ids } = await opened(3);
    await claim(ids[1] ?? '');
    expect(await tryClaim(ids[2] ?? '')).toEqual({ kind: 'skipped' });
    await db
      .update(destinationCircuits)
      .set({ probeExpiresAt: sql`now() - interval '1 second'` })
      .where(eq(destinationCircuits.destinationId, destinationId));

    expect(await claim(ids[2] ?? '')).toMatchObject({ isProbe: true });
    expect((await circuit(destinationId)).probeDeliveryId).toBe(ids[2]);
  });

  it('does not use the budget when the probing worker never reported', async () => {
    const { destinationId, ids } = await opened(2);
    const id = ids[1] ?? '';
    await claim(id);
    await db
      .update(destinationCircuits)
      .set({ probeExpiresAt: sql`now() - interval '1 second'` })
      .where(eq(destinationCircuits.destinationId, destinationId));

    expect(await claim(id)).toMatchObject({ attemptNumber: 2, cycleAttempt: 1 });
    expect((await readDelivery(db, id)).attemptBudgetBase).toBe(1);
    expect(await readAttempts(db, id)).toMatchObject([
      { outcome: 'abandoned', isProbe: true },
      { outcome: null, isProbe: true },
    ]);
  });
});

describe('the retry budget of a probe', () => {
  it('is refunded, so waiting for a broken destination never exhausts a delivery', async () => {
    const { destinationId, ids } = await opened(2);
    const id = ids[1] ?? '';

    for (let i = 0; i < 30; i++) {
      expect(await attempt(id, down)).toMatchObject({ kind: 'retry' });
      await endCooldown(destinationId);
    }

    expect(await readDelivery(db, id)).toMatchObject({
      status: 'pending',
      attemptCount: 30,
      attemptBudgetBase: 30,
    });
  });

  it('is refunded even on the last attempt of the budget', async () => {
    const { ids } = await opened(2);
    const id = ids[1] ?? '';
    await db.update(deliveries).set({ attemptCount: 11 }).where(eq(deliveries.id, id));

    expect(await attempt(id, down)).toMatchObject({ kind: 'retry' });
    expect(await readDelivery(db, id)).toMatchObject({ attemptCount: 12, attemptBudgetBase: 1 });
  });

  it('delays the probed delivery, so that another one can be probed next', async () => {
    const { ids } = await opened(2);

    await attempt(ids[1] ?? '', down, { ...next, delayMs: 10_000 });

    expect(secondsUntil((await readDelivery(db, ids[1] ?? '')).nextAttemptAt)).toBeGreaterThan(5);
  });
});

describe('expiry', () => {
  const age = (id: string, hours: number, column: 'createdAt' | 'replayedAt' = 'createdAt') =>
    db
      .update(deliveries)
      .set({ [column]: new Date(Date.now() - hours * 3_600_000) })
      .where(eq(deliveries.id, id));

  it.each([
    [71, 'pending', null],
    [73, 'dead', 'expired'],
  ])('after %i hours, a failed probe leaves the delivery %s', async (hours, status, reason) => {
    const { ids } = await opened(2);
    const id = ids[1] ?? '';
    await age(id, hours);

    await attempt(id, down);

    expect(await readDelivery(db, id)).toMatchObject({ status, deadReason: reason });
  });

  it('counts from the latest replay', async () => {
    const { ids } = await opened(2);
    const id = ids[1] ?? '';
    await age(id, 200);
    await age(id, 1, 'replayedAt');

    await attempt(id, down);

    expect((await readDelivery(db, id)).status).toBe('pending');
  });

  it('never applies to an ordinary failure', async () => {
    const { ids } = await destinationWith(1);
    await age(ids[0], 200);

    await attempt(ids[0], down);

    expect((await readDelivery(db, ids[0])).status).toBe('pending');
  });

  it.each([
    ['succeeds', ok, 'delivered'],
    ['gets a neutral answer', http(422), 'pending'],
    ['is interrupted by a shutdown', { outcome: 'aborted' as const, durationMs: 1 }, 'pending'],
  ])('does not apply when an old probe %s', async (_name, result, status) => {
    const { ids } = await opened(2);
    const id = ids[1] ?? '';
    await age(id, 200);
    const claimed = await claim(id);

    if (result.outcome === 'success') {
      await finishSuccess(db, id, claimed.attemptNumber, result);
    } else {
      await finishFailure(
        db,
        id,
        claimed.attemptNumber,
        result,
        result.outcome === 'aborted' ? 'release' : next,
      );
    }

    expect((await readDelivery(db, id)).status).toBe(status);
  });
});

describe('pause', () => {
  const setPaused = (destinationId: string, pausedAt: Date | null) =>
    db
      .update(destinationCircuits)
      .set({ pausedAt })
      .where(eq(destinationCircuits.destinationId, destinationId));

  it('refuses every claim, uses no attempt and never expires a delivery', async () => {
    const { destinationId, ids } = await opened(2);
    await setPaused(destinationId, new Date());
    for (const id of ids) await makeDue(db, id);
    await db
      .update(deliveries)
      .set({ createdAt: new Date(Date.now() - 200 * 3_600_000) })
      .where(eq(deliveries.destinationId, destinationId));
    const before = await readDelivery(db, ids[1] ?? '');

    for (let i = 0; i < 5; i++) {
      expect(await tryClaim(ids[1] ?? '')).toEqual({ kind: 'skipped' });
    }

    expect(await readDelivery(db, ids[1] ?? '')).toEqual(before);
  });

  it('lets an attempt that is out finish', async () => {
    const { destinationId, ids } = await destinationWith(1);
    const claimed = await claim(ids[0]);
    await setPaused(destinationId, new Date());

    await finishSuccess(db, ids[0], claimed.attemptNumber, ok);

    expect((await readDelivery(db, ids[0])).status).toBe('delivered');
    // A success closes the circuit but does not lift the pause.
    expect((await circuit(destinationId)).pausedAt).not.toBeNull();
  });
});

describe('the per-destination limit', () => {
  const live = async (destinationId: string) => {
    const { rows } = await db.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM deliveries
      WHERE destination_id = ${destinationId} AND locked_until > now()`);
    return rows[0]?.n;
  };

  it('is never exceeded by concurrent claims', async () => {
    for (let round = 0; round < 5; round++) {
      const { destinationId, ids } = await destinationWith(16);

      const results = await Promise.all(ids.map((id) => tryClaim(id)));

      expect(results.filter((result) => result.kind === 'claimed')).toHaveLength(5);
      expect(await live(destinationId)).toBe(5);
      const refused = ids.filter((_id, index) => results[index]?.kind === 'skipped');
      expect(await readDelivery(db, refused[0] ?? '')).toMatchObject({ attemptCount: 0 });
    }
  });

  it('frees a slot when an attempt finishes or its lease expires', async () => {
    const { ids } = await destinationWith(8);
    const claimed = [];
    for (const id of ids.slice(0, 5)) claimed.push(await claim(id));
    expect(await tryClaim(ids[5] ?? '')).toEqual({ kind: 'skipped' });

    await finishSuccess(db, ids[0], claimed[0]?.attemptNumber ?? 0, ok);
    expect(await tryClaim(ids[5] ?? '')).toMatchObject({ kind: 'claimed' });
    expect(await tryClaim(ids[6] ?? '')).toEqual({ kind: 'skipped' });
    await makeDue(db, ids[1] ?? '');

    expect(await tryClaim(ids[6] ?? '')).toMatchObject({ kind: 'claimed' });
  });

  it('does not let one busy destination block another', async () => {
    const busy = await destinationWith(6);
    for (const id of busy.ids.slice(0, 5)) await claim(id);
    const other = await destinationWith(1);

    expect(await tryClaim(other.ids[0])).toMatchObject({ kind: 'claimed' });
  });

  it('gives every destination a circuit row', async () => {
    const { rows } = await db.execute<{ missing: number }>(sql`
      SELECT count(*)::int AS missing FROM ${destinations} d
      WHERE NOT EXISTS (SELECT 1 FROM destination_circuits c WHERE c.destination_id = d.id)`);

    expect(rows[0]?.missing).toBe(0);
  });
});

describe('offers to the queue', () => {
  const offered = async (destinationId: string) =>
    (await findOffers(db, { limit: 1000, destinationId })).map((offer) => offer.deliveryId);

  it('are the oldest due deliveries, as many as there are free slots', async () => {
    const { destinationId, ids } = await destinationWith(12);

    expect(await offered(destinationId)).toEqual(ids.slice(0, 5));
    for (const id of ids.slice(0, 2)) await claim(id);

    expect(await offered(destinationId)).toHaveLength(3);
    for (const id of ids.slice(2, 5)) await claim(id);
    expect(await offered(destinationId)).toEqual([]);
  });

  it('are none while open, and one probe once the wait is over', async () => {
    const target = await destinationWith(4);
    await fail(target.ids[0], 5);
    expect(await offered(target.destinationId)).toEqual([]);

    await endCooldown(target.destinationId);
    expect(await offered(target.destinationId)).toHaveLength(1);

    const [probe] = await offered(target.destinationId);
    await claim(probe ?? '');
    expect(await offered(target.destinationId)).toEqual([]);
    await db
      .update(destinationCircuits)
      .set({ probeExpiresAt: sql`now() - interval '1 second'` })
      .where(eq(destinationCircuits.destinationId, target.destinationId));
    expect(await offered(target.destinationId)).toHaveLength(1);
  });

  it('are none while paused', async () => {
    const { destinationId } = await destinationWith(3);
    await db
      .update(destinationCircuits)
      .set({ pausedAt: new Date() })
      .where(eq(destinationCircuits.destinationId, destinationId));

    expect(await offered(destinationId)).toEqual([]);
  });

  it('give every destination its share, however large another backlog is', async () => {
    const big = await destinationWith(40);
    const small = await destinationWith(2);
    await db
      .update(deliveries)
      .set({ nextAttemptAt: sql`now() - interval '1 day'` })
      .where(eq(deliveries.destinationId, big.destinationId));

    const all = (await findOffers(db, { limit: 1000 })).map((offer) => offer.deliveryId);

    expect(all.filter((id) => big.ids.includes(id))).toHaveLength(5);
    expect(all).toEqual(expect.arrayContaining(small.ids));
    // The overall cap keeps the oldest.
    const capped = await findOffers(db, { limit: 3 });
    expect(capped.every((offer) => big.ids.includes(offer.deliveryId))).toBe(true);
  });
});
