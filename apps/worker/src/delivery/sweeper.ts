/**
 * The backstop that rebuilds the queue from Postgres: after a lost enqueue, a wiped
 * Redis, a crashed worker, or a destination that may be probed or has recovered. Each
 * sweep first expires deliveries that are past the age limit. Any number of sweepers can
 * run: duplicate adds of one attempt collapse, and expiry skips rows that are locked.
 */
import type { Database } from '@hookline/db';
import { sql } from 'drizzle-orm';
import type { DeliveryQueue } from '@hookline/queue';
import { expireOverdue } from './expiry.js';
import { findOffers, type Offer } from './offers.js';

/** The most deliveries one sweep enqueues, over all destinations. */
const BATCH_SIZE = 1000;

export async function enqueueOffers(queue: DeliveryQueue, offers: Offer[]): Promise<number> {
  let enqueued = 0;
  for (const { deliveryId, attemptCount } of offers) {
    // If Redis is not taking jobs, the rest would fail too. The next sweep retries.
    if (!(await queue.enqueue({ deliveryId, attemptCount }))) break;
    enqueued++;
  }
  return enqueued;
}

/**
 * The sweep's offers, with just-in-time compilation off for this transaction only. With
 * many busy destinations, the query looks expensive enough for Postgres to compile it,
 * and compiling then took about as long as running it.
 */
export function sweepOffers(db: Database): Promise<Offer[]> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL jit = off`);
    return findOffers(tx, { limit: BATCH_SIZE });
  });
}

export async function sweepOnce(db: Database, queue: DeliveryQueue): Promise<number> {
  return enqueueOffers(queue, await sweepOffers(db));
}

/** Sweeps at once and then every `intervalMs`, never two sweeps at a time. */
export function startSweeper(
  db: Database,
  queue: DeliveryQueue,
  intervalMs: number,
  onError: (error: unknown) => void,
  onExpired: (count: number) => void = () => undefined,
) {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let current: Promise<void> = Promise.resolve();

  const run = async () => {
    // Expiry first, so that an overdue delivery is not offered. It needs only
    // Postgres, and a failure in one step does not skip the other.
    try {
      const expired = await expireOverdue(db);
      if (expired > 0) onExpired(expired);
    } catch (error) {
      onError(error);
    }
    try {
      await sweepOnce(db, queue);
    } catch (error) {
      onError(error);
    }
    if (!stopped) timer = setTimeout(tick, intervalMs);
  };
  const tick = () => {
    current = run();
  };
  tick();

  return {
    async stop(): Promise<void> {
      stopped = true;
      clearTimeout(timer);
      await current;
    },
  };
}
