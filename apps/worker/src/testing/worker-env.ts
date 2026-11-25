/** Real Postgres, real Redis and a local receiver for worker tests. */
import { randomBytes } from 'node:crypto';
import { createTestDatabase } from '@hookline/db/testing';
import { createDeliveryQueue } from '@hookline/queue';
import { deleteQueueKeys, newQueuePrefix, testRedisUrl } from '@hookline/queue/testing';
import { loadConfig } from '../config.js';
import { startReceiver } from './receiver.js';

export async function createWorkerEnvironment() {
  const database = await createTestDatabase();
  const receiver = await startReceiver();
  const redisUrl = testRedisUrl();
  const encryptionKey = randomBytes(32);

  /** A fresh queue prefix per test keeps one test's jobs away from the next. */
  const environment = (overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
    DATABASE_URL: database.url,
    REDIS_URL: redisUrl,
    QUEUE_PREFIX: newQueuePrefix(),
    SECRET_ENCRYPTION_KEY: encryptionKey.toString('base64'),
    PUBLIC_BASE_URL: 'https://hooks.hookline.test',
    NODE_ENV: 'test',
    DELIVERY_ALLOWED_PRIVATE_TARGETS: receiver.target,
    SWEEP_INTERVAL_MS: '100',
    ...overrides,
  });

  return {
    db: database.db,
    receiver,
    redisUrl,
    encryptionKey,
    environment,
    config: (overrides: NodeJS.ProcessEnv = {}) => loadConfig(environment(overrides)),
    createQueue: async (prefix: string) => {
      const queue = createDeliveryQueue({ redisUrl, prefix });
      await queue.waitUntilReady(5000);
      return queue;
    },
    deleteQueueKeys: (prefix: string) => deleteQueueKeys(redisUrl, prefix),
    close: async () => {
      await receiver.close();
      await database.drop();
    },
  };
}

export async function until(
  check: () => boolean | Promise<boolean>,
  timeoutMs = 10_000,
): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('Condition not met in time');
}

export const pause = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));
