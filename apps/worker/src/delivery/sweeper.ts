/**
 * The backstop that rebuilds the queue from Postgres: after a lost enqueue, a wiped
 * Redis, a crashed worker, or a destination that may be probed or has recovered. Any
 * number of sweepers can run, because duplicate adds of one attempt collapse.
 */
import type { Database } from '@hookline/db';
import type { DeliveryQueue } from '@hookline/queue';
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

export async function sweepOnce(db: Database, queue: DeliveryQueue): Promise<number> {
  return enqueueOffers(queue, await findOffers(db, { limit: BATCH_SIZE }));
}

/** Sweeps at once and then every `intervalMs`, never two sweeps at a time. */
export function startSweeper(
  db: Database,
  queue: DeliveryQueue,
  intervalMs: number,
  onError: (error: unknown) => void,
) {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let current: Promise<void> = Promise.resolve();

  const run = async () => {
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
