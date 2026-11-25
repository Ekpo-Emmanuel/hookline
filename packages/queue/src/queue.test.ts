/** Pins down the BullMQ behaviour that the design relies on, against real Redis. */
import { randomUUID } from 'node:crypto';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  createDeliveryQueue,
  DELIVERY_QUEUE_NAME,
  type DeliveryJob,
  deliveryJobId,
  type DeliveryQueue,
} from './index.js';
import {
  deleteQueueKeys,
  newQueuePrefix,
  startStallableRedisProxy,
  testRedisUrl,
} from './testing.js';

const redisUrl = testRedisUrl();
const prefix = newQueuePrefix();
let queue: DeliveryQueue;
let inspector: Queue;
const workers: Worker[] = [];
const connections: Redis[] = [];

beforeAll(async () => {
  queue = createDeliveryQueue({ redisUrl, prefix });
  expect(await queue.waitUntilReady(5000)).toBe(true);
  const connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
  connections.push(connection);
  inspector = new Queue(DELIVERY_QUEUE_NAME, { connection, prefix });
});

afterEach(async () => {
  await Promise.all(workers.splice(0).map((worker) => worker.close()));
  await inspector.obliterate({ force: true });
});

afterAll(async () => {
  await queue.close();
  await inspector.close();
  for (const connection of connections) connection.disconnect();
  await deleteQueueKeys(redisUrl, prefix);
});

function startWorker(handle: (job: DeliveryJob) => Promise<void>) {
  const connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
  connections.push(connection);
  workers.push(
    new Worker<DeliveryJob>(DELIVERY_QUEUE_NAME, (job) => handle(job.data), { connection, prefix }),
  );
}

async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('Condition not met in time');
}

const jobCount = async () => {
  const counts = await inspector.getJobCounts(
    'waiting',
    'delayed',
    'active',
    'completed',
    'failed',
  );
  return Object.values(counts).reduce((sum, count) => sum + count, 0);
};

const job = (attemptCount = 0): DeliveryJob => ({ deliveryId: randomUUID(), attemptCount });

describe('delivery queue', () => {
  it('uses the delivery ID and attempt count as the job ID', () => {
    expect(deliveryJobId({ deliveryId: 'abc', attemptCount: 3 })).toBe('abc_3');
  });

  it('collapses duplicate adds of one attempt', async () => {
    const first = job();

    expect(await queue.enqueue(first)).toBe(true);
    await queue.enqueue(first);

    expect(await jobCount()).toBe(1);
  });

  it('lets a running job add the next attempt, but not its own ID', async () => {
    const first = job(0);
    const seen: number[] = [];
    let countAfterSameId = 0;
    startWorker(async (data) => {
      seen.push(data.attemptCount);
      if (data.attemptCount !== 0) return;
      await queue.enqueue(data, 50);
      countAfterSameId = await jobCount();
      await queue.enqueue({ ...data, attemptCount: 1 }, 100);
    });

    await queue.enqueue(first);
    await until(() => seen.length === 2);

    expect(countAfterSameId).toBe(1);
    expect(seen).toEqual([0, 1]);
  });

  it.each(['completes', 'fails'])('frees the ID after a job %s', async (ending) => {
    const first = job();
    let runs = 0;
    startWorker(() => {
      runs++;
      return ending === 'fails' ? Promise.reject(new Error('boom')) : Promise.resolve();
    });

    await queue.enqueue(first);
    await until(async () => runs === 1 && (await jobCount()) === 0);
    await queue.enqueue(first);

    await until(() => runs === 2);
  });

  it('gives up quickly while Redis is unreachable', async () => {
    const unreachable = createDeliveryQueue({ redisUrl: 'redis://127.0.0.1:1', prefix });
    const started = Date.now();

    expect(await unreachable.enqueue(job())).toBe(false);

    expect(Date.now() - started).toBeLessThan(100);
    await unreachable.close();
  });

  it('gives up if a connected Redis stops answering', async () => {
    const proxy = await startStallableRedisProxy(redisUrl);
    const stalling = createDeliveryQueue({ redisUrl: proxy.url, prefix });
    expect(await stalling.waitUntilReady(5000)).toBe(true);
    expect(await stalling.enqueue(job())).toBe(true);
    proxy.stall();
    const started = Date.now();

    expect(await stalling.enqueue(job())).toBe(false);

    expect(Date.now() - started).toBeGreaterThanOrEqual(200);
    expect(Date.now() - started).toBeLessThan(1500);
    await stalling.close();
    await proxy.close();
  });
});
