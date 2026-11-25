import { randomBytes } from 'node:crypto';
import { createTestDatabase } from '@hookline/db/testing';
import { deleteQueueKeys, newQueuePrefix, testRedisUrl } from '@hookline/queue/testing';
import { loadConfig } from './config.js';
import { createApp } from './create-app.js';
import { DeliveryQueueService } from './queue.module.js';

/** The real application over real HTTP, on a throwaway Postgres database. */
export async function startTestApp(env: NodeJS.ProcessEnv = {}) {
  const database = await createTestDatabase();
  const adminApiKey = randomBytes(32).toString('hex');
  const config = loadConfig({
    DATABASE_URL: database.url,
    REDIS_URL: testRedisUrl(),
    QUEUE_PREFIX: newQueuePrefix(),
    ADMIN_API_KEY: adminApiKey,
    SECRET_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    PUBLIC_BASE_URL: 'https://hooks.example.test',
    ...env,
  });
  const app = await createApp(config, false);
  await app.listen(0, '127.0.0.1');
  const baseUrl = await app.getUrl();

  /** A management request, authorized unless `authorization` says otherwise. */
  const admin = async (
    method: string,
    path: string,
    body?: unknown,
    authorization: string | null = `Bearer ${adminApiKey}`,
  ) => {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(authorization === null ? {} : { authorization }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return {
      status: response.status,
      text,
      body: (text ? JSON.parse(text) : undefined) as unknown,
    };
  };

  const stop = async () => {
    await app.close();
    await database.drop();
    await deleteQueueKeys(testRedisUrl(), config.queuePrefix);
  };

  /** The queue connects in the background, and enqueueing is skipped until then. */
  const queueReady = async () => {
    if (!(await app.get(DeliveryQueueService).queue.waitUntilReady(5000))) {
      throw new Error('The queue did not connect');
    }
  };

  return { db: database.db, config, baseUrl, admin, queueReady, stop };
}
