import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { createTestDatabase } from '@hookline/db/testing';
import { deleteQueueKeys, newQueuePrefix, testRedisUrl } from '@hookline/queue/testing';
import { loadConfig } from './config.js';
import { createApp } from './create-app.js';
import { DeliveryQueueService } from './queue.module.js';

/** A management request, authorized unless `authorization` says otherwise. */
function managementClient(baseUrl: string, adminApiKey: string) {
  return async (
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
}

/** The real application over real HTTP, on a throwaway Postgres database. */
export async function startTestApp(env: NodeJS.ProcessEnv = {}) {
  const database = await createTestDatabase();
  const adminApiKey = randomBytes(32).toString('hex');
  const dashboardKeys = generateKeyPairSync('ed25519');
  const config = loadConfig({
    DATABASE_URL: database.url,
    REDIS_URL: testRedisUrl(),
    QUEUE_PREFIX: newQueuePrefix(),
    ADMIN_API_KEY: adminApiKey,
    SECRET_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    PUBLIC_BASE_URL: 'https://hooks.example.test',
    DASHBOARD_TOKEN_PUBLIC_KEY: dashboardKeys.publicKey
      .export({ format: 'der', type: 'spki' })
      .toString('base64'),
    ...env,
  });
  const app = await createApp(config, false);
  await app.listen(0, '127.0.0.1');
  const baseUrl = await app.getUrl();

  const admin = managementClient(baseUrl, adminApiKey);
  const others: Awaited<ReturnType<typeof createApp>>[] = [];

  /**
   * Another instance on the same database whose admin key acts in `workspaceId`. No
   * environment variable can do this: it exists for tests of isolation.
   */
  const actingAs = async (workspaceId: string) => {
    const other = await createApp({ ...config, adminWorkspaceId: workspaceId }, false);
    others.push(other);
    await other.listen(0, '127.0.0.1');
    const url = await other.getUrl();
    return { app: other, baseUrl: url, admin: managementClient(url, adminApiKey) };
  };

  const stop = async () => {
    for (const other of others) await other.close();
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

  /** The dashboard's half of the token key pair. */
  const dashboardPrivateKey = dashboardKeys.privateKey;
  const db = database.db;
  return { app, db, config, baseUrl, admin, actingAs, queueReady, stop, dashboardPrivateKey };
}
