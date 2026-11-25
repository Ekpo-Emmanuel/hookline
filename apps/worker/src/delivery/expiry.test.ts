import { deliveries, destinationCircuits } from '@hookline/db';
import { createTestDatabase, type TestDatabase } from '@hookline/db/testing';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDelivery, makeDue, readAttempts, readDelivery } from '../testing/fixtures.js';
import { claimDelivery, finishFailure, finishSuccess } from './delivery-store.js';
import { expireOverdue } from './expiry.js';

let database: TestDatabase;
let db: TestDatabase['db'];

beforeAll(async () => {
  database = await createTestDatabase();
  db = database.db;
});

afterAll(async () => {
  await database.drop();
});

// A pass looks at every delivery, so each test starts without any.
beforeEach(async () => {
  await db.execute(sql`TRUNCATE delivery_attempts, deliveries`);
});

const limits = { leaseMs: 60_000, maxAttempts: 12 };
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000);

async function delivery(values: Partial<typeof deliveries.$inferInsert> = {}) {
  const id = await createDelivery(db);
  await db
    .update(deliveries)
    .set({ createdAt: hoursAgo(73), ...values })
    .where(eq(deliveries.id, id));
  return id;
}

const setCircuit = async (id: string, values: Partial<typeof destinationCircuits.$inferInsert>) => {
  const { destinationId } = await readDelivery(db, id);
  await db
    .update(destinationCircuits)
    .set(values)
    .where(eq(destinationCircuits.destinationId, destinationId));
};

const open = {
  state: 'open' as const,
  cooldownMs: 600_000,
  nextProbeAt: new Date(Date.now() + 600_000),
};

const status = async (id: string) => (await readDelivery(db, id)).status;

describe('the expiry pass', () => {
  it('expires a delivery over 72 hours old that no attempt ever touched', async () => {
    const old = await delivery();
    const young = await delivery({ createdAt: hoursAgo(71) });

    expect(await expireOverdue(db)).toBe(1);

    const row = await readDelivery(db, old);
    expect(row).toMatchObject({
      status: 'dead',
      deadReason: 'expired',
      attemptCount: 0,
      nextAttemptAt: null,
      lockedUntil: null,
    });
    expect(row.deadAt).toBeInstanceOf(Date);
    expect(await readAttempts(db, old)).toEqual([]);
    expect(await status(young)).toBe('pending');
  });

  it('does not need a probe: it covers every delivery waiting behind an open circuit', async () => {
    const waiting = await delivery();
    await setCircuit(waiting, open);

    expect(await expireOverdue(db)).toBe(1);
  });

  it('expires one that is waiting for a retry', async () => {
    const id = await delivery({ attemptCount: 3, nextAttemptAt: new Date(Date.now() + 3_600_000) });

    await expireOverdue(db);

    expect(await status(id)).toBe('dead');
  });

  it.each([
    [1, 'pending'],
    [73, 'dead'],
  ])('counts from the latest replay, %i hours ago: %s', async (hours, expected) => {
    const id = await delivery({ createdAt: hoursAgo(500), replayedAt: hoursAgo(hours) });

    await expireOverdue(db);

    expect(await status(id)).toBe(expected);
  });

  it('skips a paused destination', async () => {
    const paused = await delivery();
    await setCircuit(paused, { pausedAt: new Date() });
    const other = await delivery();

    expect(await expireOverdue(db)).toBe(1);
    expect(await status(other)).toBe('dead');
    expect(await status(paused)).toBe('pending');
  });

  it.each([
    [71, 'pending'],
    [73, 'dead'],
  ])('counts from the lifting of a pause, %i hours ago: %s', async (hours, expected) => {
    const id = await delivery({ createdAt: hoursAgo(500) });
    await setCircuit(id, { resumedAt: hoursAgo(hours) });

    await expireOverdue(db);

    expect(await status(id)).toBe(expected);
  });

  it.each([
    ['a replay after the resume', { replayedAt: hoursAgo(1) }, hoursAgo(100)],
    ['a resume after the replay', { replayedAt: hoursAgo(100) }, hoursAgo(1)],
  ])('counts from whichever is later: %s', async (_name, values, resumedAt) => {
    const id = await delivery({ createdAt: hoursAgo(500), ...values });
    await setCircuit(id, { resumedAt });

    expect(await expireOverdue(db)).toBe(0);
  });

  it('leaves delivered and already dead deliveries alone', async () => {
    const delivered = await delivery({
      status: 'delivered',
      deliveredAt: hoursAgo(72),
      nextAttemptAt: null,
    });
    const dead = await delivery({
      status: 'dead',
      deadAt: hoursAgo(1),
      deadReason: 'attempts_exhausted',
      nextAttemptAt: null,
    });
    const before = [await readDelivery(db, delivered), await readDelivery(db, dead)];

    expect(await expireOverdue(db)).toBe(0);

    expect([await readDelivery(db, delivered), await readDelivery(db, dead)]).toEqual(before);
  });

  it('works in batches, oldest first', async () => {
    const ids = [];
    for (const hours of [90, 120, 80, 110, 100]) {
      ids.push(await delivery({ createdAt: hoursAgo(hours) }));
    }

    expect(await expireOverdue(db, 2)).toBe(2);

    expect(await Promise.all(ids.map(status))).toEqual([
      'pending',
      'dead',
      'pending',
      'dead',
      'pending',
    ]);
    expect(await expireOverdue(db, 2)).toBe(2);
    expect(await expireOverdue(db, 2)).toBe(1);
    expect(await expireOverdue(db, 2)).toBe(0);
  });

  it('expires each delivery once when several passes run together', async () => {
    for (let i = 0; i < 20; i++) await delivery();

    const counts = await Promise.all(Array.from({ length: 8 }, () => expireOverdue(db, 5)));

    const rest = await expireOverdue(db, 100);
    expect(counts.reduce((sum, count) => sum + count, rest)).toBe(20);
  });

  it('waits for an attempt that is out, whose result still counts', async () => {
    const id = await delivery();
    await claimDelivery(db, id, 0, limits);

    expect(await expireOverdue(db)).toBe(0);
    await finishSuccess(db, id, 1, { outcome: 'success', responseStatus: 200, durationMs: 1 });

    expect(await status(id)).toBe('delivered');
  });

  it('expires it on the next pass once that attempt has failed', async () => {
    const id = await delivery();
    await claimDelivery(db, id, 0, limits);
    await finishFailure(
      db,
      id,
      1,
      { outcome: 'http_error', responseStatus: 500, durationMs: 1 },
      { delayMs: 60_000, maxAttempts: 12 },
    );
    expect(await status(id)).toBe('pending');

    expect(await expireOverdue(db)).toBe(1);
  });

  it('closes an attempt that never reported, so it cannot act after a replay', async () => {
    const id = await delivery();
    await claimDelivery(db, id, 0, limits);
    await makeDue(db, id);

    expect(await expireOverdue(db)).toBe(1);
    expect(await readAttempts(db, id)).toMatchObject([{ outcome: 'abandoned' }]);

    // Replayed, and then the stalled worker reports.
    await db
      .update(deliveries)
      .set({
        status: 'pending',
        deadAt: null,
        deadReason: null,
        nextAttemptAt: new Date(),
        attemptBudgetBase: 1,
        replayCount: 1,
        replayedAt: new Date(),
      })
      .where(eq(deliveries.id, id));
    const effect = await finishFailure(
      db,
      id,
      1,
      { outcome: 'http_error', responseStatus: 500, durationMs: 1 },
      { delayMs: 0, maxAttempts: 0 },
    );

    expect(effect).toEqual({ kind: 'stale' });
    expect(await status(id)).toBe('pending');
  });

  it('is not done by a failed probe itself, even on an old delivery', async () => {
    const id = await delivery();
    await setCircuit(id, { ...open, nextProbeAt: hoursAgo(1) });
    await claimDelivery(db, id, 0, limits);

    const effect = await finishFailure(
      db,
      id,
      1,
      { outcome: 'http_error', responseStatus: 500, durationMs: 1 },
      { delayMs: 0, maxAttempts: 12 },
    );

    expect(effect.kind).toBe('retry');
    expect(await status(id)).toBe('pending');
  });
});
