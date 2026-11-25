import { randomUUID } from 'node:crypto';
import { deliveries } from '@hookline/db';
import { createTestDatabase, type TestDatabase } from '@hookline/db/testing';
import { eq } from 'drizzle-orm';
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
const claim = (id: string, count: number) => claimDelivery(db, id, count, limits);

const ok: AttemptResult = { outcome: 'success', responseStatus: 200, durationMs: 5 };
const bad: AttemptResult = { outcome: 'http_error', responseStatus: 500, durationMs: 5 };
const retryIn = (delayMs: number) => ({ delayMs, maxAttempts: limits.maxAttempts });

const secondsUntil = (date: Date | null) => ((date?.getTime() ?? 0) - Date.now()) / 1000;

const setCount = (id: string, attemptCount: number) =>
  db.update(deliveries).set({ attemptCount }).where(eq(deliveries.id, id));

const dueIds = async () => (await findOffers(db, { limit: 1000 })).map((row) => row.deliveryId);

describe('claiming', () => {
  it('takes a lease, counts the attempt and records it', async () => {
    const id = await createDelivery(db);

    const result = await claim(id, 0);

    expect(result).toMatchObject({ kind: 'claimed', delivery: { attemptNumber: 1 } });
    const row = await readDelivery(db, id);
    expect(row).toMatchObject({ status: 'pending', attemptCount: 1 });
    expect(row.nextAttemptAt).toEqual(row.lockedUntil);
    expect(secondsUntil(row.lockedUntil)).toBeGreaterThan(50);
    expect(await readAttempts(db, id)).toMatchObject([{ attemptNumber: 1, outcome: null }]);
    expect(await dueIds()).not.toContain(id);
  });

  it('lets exactly one of many concurrent claims win', async () => {
    const ids = await Promise.all(Array.from({ length: 5 }, () => createDelivery(db)));

    for (const id of ids) {
      const results = await Promise.all(Array.from({ length: 8 }, () => claim(id, 0)));

      expect(results.filter((result) => result.kind === 'claimed')).toHaveLength(1);
      expect(results.filter((result) => result.kind === 'skipped')).toHaveLength(7);
      expect(await readAttempts(db, id)).toHaveLength(1);
      expect((await readDelivery(db, id)).attemptCount).toBe(1);
    }
  });

  it('skips a job with a stale or unknown count', async () => {
    const id = await createDelivery(db);

    expect(await claim(id, 1)).toEqual({ kind: 'skipped' });
    expect(await claim(randomUUID(), 0)).toEqual({ kind: 'skipped' });
    expect((await readDelivery(db, id)).attemptCount).toBe(0);
  });

  it('skips a delivery that is not yet due', async () => {
    const id = await createDelivery(db);
    await claim(id, 0);
    await finishFailure(db, id, 1, bad, retryIn(30_000));

    expect(await claim(id, 1)).toEqual({ kind: 'skipped' });
  });

  it('skips a leased delivery, even with the current count', async () => {
    const id = await createDelivery(db);
    await claim(id, 0);

    expect(await claim(id, 1)).toEqual({ kind: 'skipped' });
  });

  it('takes over after the lease expires and marks the old attempt abandoned', async () => {
    const id = await createDelivery(db);
    await claim(id, 0);
    await makeDue(db, id);
    expect(await dueIds()).toContain(id);

    expect(await claim(id, 1)).toMatchObject({ kind: 'claimed' });

    expect(await readAttempts(db, id)).toMatchObject([
      { attemptNumber: 1, outcome: 'abandoned' },
      { attemptNumber: 2, outcome: null },
    ]);
  });

  it('marks the delivery dead if the last attempt never reported back', async () => {
    const id = await createDelivery(db);
    await setCount(id, 11);
    expect(await claim(id, 11)).toMatchObject({ kind: 'claimed' });
    await makeDue(db, id);

    expect(await claim(id, 12)).toMatchObject({ kind: 'exhausted' });

    expect(await readDelivery(db, id)).toMatchObject({
      status: 'dead',
      attemptCount: 12,
      nextAttemptAt: null,
      lockedUntil: null,
    });
    expect(await readAttempts(db, id)).toMatchObject([{ outcome: 'abandoned' }]);
  });
});

describe('finishing', () => {
  it('marks a success delivered', async () => {
    const id = await createDelivery(db);
    await claim(id, 0);

    await finishSuccess(db, id, 1, ok);

    const row = await readDelivery(db, id);
    expect(row).toMatchObject({ status: 'delivered', nextAttemptAt: null, lockedUntil: null });
    expect(row.deliveredAt).toBeInstanceOf(Date);
    expect(await readAttempts(db, id)).toMatchObject([{ outcome: 'success', responseStatus: 200 }]);
  });

  it('schedules a retry from the database clock and releases the lease', async () => {
    const id = await createDelivery(db);
    await claim(id, 0);

    const effect = await finishFailure(db, id, 1, bad, retryIn(40_000));

    expect(effect).toEqual({ kind: 'retry', attemptCount: 1, delayMs: 40_000 });
    const row = await readDelivery(db, id);
    expect(row).toMatchObject({ status: 'pending', lockedUntil: null });
    expect(secondsUntil(row.nextAttemptAt)).toBeGreaterThan(35);
    expect(secondsUntil(row.nextAttemptAt)).toBeLessThan(45);
  });

  it('marks the delivery dead after the twelfth failure, not the eleventh', async () => {
    const id = await createDelivery(db);
    await setCount(id, 10);
    await claim(id, 10);
    expect((await finishFailure(db, id, 11, bad, retryIn(0))).kind).toBe('retry');
    await claim(id, 11);

    expect(await finishFailure(db, id, 12, bad, retryIn(0))).toEqual({ kind: 'dead' });
    expect(await readDelivery(db, id)).toMatchObject({ status: 'dead', nextAttemptAt: null });
  });

  it('ignores the failure of a stale worker', async () => {
    const id = await createDelivery(db);
    await claim(id, 0);
    await makeDue(db, id);
    await claim(id, 1);
    const before = await readDelivery(db, id);

    const effect = await finishFailure(db, id, 1, bad, retryIn(0));

    expect(effect).toEqual({ kind: 'stale' });
    // The newer worker keeps its lease.
    expect(await readDelivery(db, id)).toEqual(before);
    expect(await readAttempts(db, id)).toMatchObject([{ outcome: 'abandoned' }, { outcome: null }]);
  });

  it('accepts a late success from a stale worker', async () => {
    const id = await createDelivery(db);
    await claim(id, 0);
    await makeDue(db, id);
    await claim(id, 1);

    await finishSuccess(db, id, 1, ok);

    expect((await readDelivery(db, id)).status).toBe('delivered');
    expect(await readAttempts(db, id)).toMatchObject([{ outcome: 'success' }, { outcome: null }]);

    // The newer attempt can still record what happened, without undoing the success.
    expect(await finishFailure(db, id, 2, bad, retryIn(0))).toEqual({ kind: 'stale' });
    expect((await readDelivery(db, id)).status).toBe('delivered');
    expect(await readAttempts(db, id)).toMatchObject([
      { outcome: 'success' },
      { outcome: 'http_error' },
    ]);
  });

  it('releases an interrupted attempt, due now', async () => {
    const id = await createDelivery(db);
    await claim(id, 0);

    await finishFailure(db, id, 1, { outcome: 'aborted', durationMs: 1 }, 'release');

    expect(await readDelivery(db, id)).toMatchObject({ status: 'pending', lockedUntil: null });
    expect(await dueIds()).toContain(id);
  });

  it('does not mark an interrupted last attempt dead until the next claim', async () => {
    const id = await createDelivery(db);
    await setCount(id, 11);
    await claim(id, 11);

    await finishFailure(db, id, 12, { outcome: 'aborted', durationMs: 1 }, 'release');

    expect((await readDelivery(db, id)).status).toBe('pending');
    expect(await claim(id, 12)).toMatchObject({ kind: 'exhausted' });
  });
});

describe('finding due deliveries', () => {
  it('skips finished, future and leased deliveries, and returns the oldest first', async () => {
    const [due, older, future, leased, done] = await Promise.all(
      Array.from({ length: 5 }, () => createDelivery(db)),
    );
    if (!due || !older || !future || !leased || !done) throw new Error('missing fixture');
    await makeDue(db, older);
    await claim(future, 0);
    await finishFailure(db, future, 1, bad, retryIn(60_000));
    await claim(leased, 0);
    await claim(done, 0);
    await finishSuccess(db, done, 1, ok);

    const mine = new Set([due, older, future, leased, done]);
    const found = (await dueIds()).filter((id) => mine.has(id));

    expect(found).toEqual([older, due]);
  });
});

describe('the retry budget', () => {
  /** A delivery that has used 12 attempts and was then given a new budget. */
  async function withNewBudget() {
    const id = await createDelivery(db);
    await db
      .update(deliveries)
      .set({ attemptCount: 12, attemptBudgetBase: 12 })
      .where(eq(deliveries.id, id));
    return id;
  }

  it('counts from the budget base, while the attempt number keeps rising', async () => {
    const id = await withNewBudget();

    expect(await claim(id, 12)).toMatchObject({
      kind: 'claimed',
      delivery: { attemptNumber: 13, cycleAttempt: 1 },
    });
    expect((await finishFailure(db, id, 13, bad, retryIn(0))).kind).toBe('retry');
  });

  it('is exhausted twelve attempts after the base', async () => {
    const id = await withNewBudget();
    await setCount(id, 23);
    await claim(id, 23);

    expect(await finishFailure(db, id, 24, bad, retryIn(0))).toEqual({ kind: 'dead' });
    const row = await readDelivery(db, id);
    expect(row).toMatchObject({ status: 'dead', deadReason: 'attempts_exhausted' });
    expect(row.deadAt).toBeInstanceOf(Date);
  });

  it('lets a late success revive a delivery that was marked dead', async () => {
    const id = await createDelivery(db);
    await setCount(id, 11);
    await claim(id, 11);
    await makeDue(db, id);
    expect(await claim(id, 12)).toMatchObject({ kind: 'exhausted' });

    await finishSuccess(db, id, 12, ok);

    expect(await readDelivery(db, id)).toMatchObject({
      status: 'delivered',
      deadAt: null,
      deadReason: null,
    });
  });
});

describe('a stale worker after a replay', () => {
  /**
   * Worker A claims the last attempt and stalls. Its lease expires, the delivery is
   * marked dead, and it is replayed. A replay keeps attempt_count, so A's count still
   * matches when it finally reports.
   */
  async function replayedWhileAttemptIsOut() {
    const id = await createDelivery(db);
    await setCount(id, 11);
    await claim(id, 11);
    await makeDue(db, id);
    expect(await claim(id, 12)).toMatchObject({ kind: 'exhausted' });
    await db
      .update(deliveries)
      .set({
        status: 'pending',
        deadAt: null,
        deadReason: null,
        nextAttemptAt: new Date(),
        attemptBudgetBase: 12,
        replayCount: 1,
      })
      .where(eq(deliveries.id, id));
    return id;
  }

  it.each([
    ['mark it dead again', { delayMs: 0, maxAttempts: 0 }],
    ['postpone it', { delayMs: 3_600_000, maxAttempts: 12 }],
    ['release it', 'release' as const],
  ])('cannot %s', async (_name, next) => {
    const id = await replayedWhileAttemptIsOut();
    const before = await readDelivery(db, id);

    expect(await finishFailure(db, id, 12, bad, next)).toEqual({ kind: 'stale' });

    expect(await readDelivery(db, id)).toEqual(before);
    expect(await readAttempts(db, id)).toMatchObject([{ outcome: 'abandoned' }]);
  });
});
