import { createDatabase } from '@hookline/db';
import {
  createDeliveryQueue,
  DELIVERY_QUEUE_NAME,
  type DeliveryJob,
  settleWithin,
} from '@hookline/queue';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import type { Config } from '../config.js';
import { processDelivery } from './process-delivery.js';
import { startSweeper } from './sweeper.js';

/** How long to wait, after aborting requests, for their results to be recorded. */
const CLEANUP_TIMEOUT_MS = 5000;
const ERROR_LOG_INTERVAL_MS = 10_000;

export interface RuntimeOptions {
  log?: (message: string) => void;
  random?: () => number;
}

/** Everything one worker process runs: queue consumer, producer and sweeper. */
export function startDeliveryRuntime(config: Config, options: RuntimeOptions = {}) {
  const log = options.log ?? (() => undefined);
  // Drizzle's own message holds query parameters, so only the cause is logged.
  let lastErrorLog = 0;
  const logError = (context: string, error: unknown) => {
    if (Date.now() - lastErrorLog < ERROR_LOG_INTERVAL_MS) return;
    lastErrorLog = Date.now();
    log(`${context}: ${describe(error)}`);
  };

  const { db, pool } = createDatabase(config.databaseUrl, { max: config.concurrency });
  pool.on('error', (error) => {
    logError('Database connection', error);
  });
  const queue = createDeliveryQueue({
    redisUrl: config.redisUrl,
    prefix: config.queuePrefix,
    onError: (error) => {
      logError('Queue', error);
    },
  });

  const shutdown = new AbortController();
  const inFlight = new Set<Promise<void>>();
  const connection = new Redis(config.redisUrl, { maxRetriesPerRequest: null });
  connection.on('error', (error) => {
    logError('Redis', error);
  });

  const worker = new Worker<DeliveryJob>(
    DELIVERY_QUEUE_NAME,
    async (job) => {
      const work = processDelivery(
        {
          db,
          queue,
          config,
          shutdown: shutdown.signal,
          random: options.random ?? Math.random,
          log,
        },
        job.data,
      );
      inFlight.add(work);
      try {
        await work;
      } catch (error) {
        // The job fails and is removed. The lease expires and the sweeper retries.
        logError('Delivery job', error);
        throw error;
      } finally {
        inFlight.delete(work);
      }
    },
    { connection, prefix: config.queuePrefix, concurrency: config.concurrency },
  );
  worker.on('error', (error) => {
    logError('Worker', error);
  });

  const sweeper = startSweeper(
    db,
    queue,
    config.sweepIntervalMs,
    (error) => {
      logError('Sweeper', error);
    },
    (count) => {
      log(`Expired ${String(count)} deliveries that were pending too long`);
    },
  );

  async function shutDown(): Promise<void> {
    const sweeperStopped = sweeper.stop();
    // Stops taking jobs at once.
    const workerClosed = worker.close();

    const idle = () => Promise.allSettled([...inFlight]);
    if (!(await settleWithin(idle(), config.shutdownGraceMs))) {
      log(`Aborting ${String(inFlight.size)} unfinished deliveries`);
    }
    // Also stops a job that was fetched just as the shutdown began.
    shutdown.abort();
    await settleWithin(idle(), CLEANUP_TIMEOUT_MS);

    await settleWithin(sweeperStopped, CLEANUP_TIMEOUT_MS);
    await settleWithin(workerClosed, CLEANUP_TIMEOUT_MS);
    await queue.close();
    connection.disconnect();
    // Anything not recorded by now is recovered when its lease expires.
    await settleWithin(pool.end(), CLEANUP_TIMEOUT_MS);
  }

  let stopping: Promise<void> | undefined;
  return {
    /** Lets running deliveries finish, then aborts and releases the rest. */
    stop: () => (stopping ??= shutDown()),
  };
}

function describe(error: unknown): string {
  if (!(error instanceof Error)) return 'A non-error value was thrown';
  const { cause } = error;
  if (cause instanceof Error) return `${error.name} caused by ${cause.name}: ${cause.message}`;
  return error.message.startsWith('Failed query')
    ? `${error.name}: database query failed`
    : `${error.name}: ${error.message}`;
}
