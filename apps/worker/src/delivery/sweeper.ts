/**
 * The backstop that rebuilds the queue from Postgres: after a lost enqueue, a wiped
 * Redis or a crashed worker. Any number of sweepers can run, because duplicate adds of
 * one attempt collapse.
 */
import type { Database } from '@hookline/db';
import type { DeliveryQueue } from '@hookline/queue';
import { findDueDeliveries } from './delivery-store.js';

const BATCH_SIZE = 500;

export async function sweepOnce(db: Database, queue: DeliveryQueue): Promise<number> {
  const due = await findDueDeliveries(db, BATCH_SIZE);
  let enqueued = 0;
  for (const delivery of due) {
    // If Redis is not taking jobs, the rest would fail too. The next sweep retries.
    if (!(await queue.enqueue(delivery))) break;
    enqueued++;
  }
  return enqueued;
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
