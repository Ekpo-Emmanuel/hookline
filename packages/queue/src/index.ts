/**
 * The BullMQ queue that moves deliveries to workers. Redis only moves work: what is
 * due, and how often it was tried, is decided by Postgres.
 */
import { type JobsOptions, Queue } from 'bullmq';
import { Redis } from 'ioredis';

export const DELIVERY_QUEUE_NAME = 'deliveries';
export const DEFAULT_QUEUE_PREFIX = 'hookline';
const ADD_TIMEOUT_MS = 250;
const CLOSE_TIMEOUT_MS = 2000;

export interface DeliveryJob {
  deliveryId: string;
  /** The delivery's attempt_count when it was enqueued. */
  attemptCount: number;
}

/**
 * BullMQ ignores an add while a job with the same ID exists, so duplicate enqueues of
 * one attempt collapse. The next attempt has a new count and therefore a new ID.
 * BullMQ rejects ":" in custom IDs.
 */
export const deliveryJobId = ({ deliveryId, attemptCount }: DeliveryJob) =>
  `${deliveryId}_${String(attemptCount)}`;

export const DELIVERY_JOB_OPTIONS = {
  // Retries are scheduled by Postgres, not by BullMQ.
  attempts: 1,
  // A kept job would block its ID, so a later add would be silently ignored.
  removeOnComplete: true,
  removeOnFail: true,
} satisfies JobsOptions;

export interface QueueSettings {
  redisUrl: string;
  prefix: string;
  /** Called for connection errors. ioredis reconnects by itself. */
  onError?: ((error: Error) => void) | undefined;
}

export function createDeliveryQueue({ redisUrl, prefix, onError }: QueueSettings) {
  const connection = new Redis(redisUrl, { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
  const queue = new Queue<DeliveryJob>(DELIVERY_QUEUE_NAME, { connection, prefix });
  const report = (error: Error) => onError?.(error);
  connection.on('error', report);
  queue.on('error', report);

  return {
    /**
     * Best effort, and never blocks for long. False means the job may not be queued,
     * which is safe: the sweeper finds the delivery in Postgres. Without these limits,
     * `add` stays pending for as long as Redis is unreachable.
     */
    async enqueue(job: DeliveryJob, delayMs = 0): Promise<boolean> {
      // Skipping here also stops adds from piling up during an outage.
      if (connection.status !== 'ready') return false;
      let timer: NodeJS.Timeout | undefined;
      const added = queue
        .add('deliver', job, {
          ...DELIVERY_JOB_OPTIONS,
          jobId: deliveryJobId(job),
          delay: Math.max(0, Math.round(delayMs)),
        })
        .then(
          () => true,
          (error: unknown) => {
            report(error instanceof Error ? error : new Error('Could not add a job'));
            return false;
          },
        );
      const timedOut = new Promise<boolean>((resolve) => {
        timer = setTimeout(resolve, ADD_TIMEOUT_MS, false);
      });
      try {
        return await Promise.race([added, timedOut]);
      } finally {
        clearTimeout(timer);
      }
    },

    /** Resolves false if Redis is not ready in time. Never rejects. */
    async waitUntilReady(timeoutMs: number): Promise<boolean> {
      const until = Date.now() + timeoutMs;
      while (connection.status !== 'ready') {
        if (Date.now() >= until) return false;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      return true;
    },

    async close(): Promise<void> {
      await settleWithin(queue.close(), CLOSE_TIMEOUT_MS);
      connection.disconnect();
    },
  };
}

export type DeliveryQueue = ReturnType<typeof createDeliveryQueue>;

/** Waits for a promise, but not longer than `timeoutMs`. True if it settled. */
export async function settleWithin(promise: Promise<unknown>, timeoutMs: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<boolean>((resolve) => {
    timer = setTimeout(resolve, timeoutMs, false);
  });
  const settled = promise.then(
    () => true,
    () => true,
  );
  try {
    return await Promise.race([settled, timedOut]);
  } finally {
    clearTimeout(timer);
  }
}
