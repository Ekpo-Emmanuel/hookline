import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { DEFAULT_WORKSPACE_ID, insertApiKey } from '@hookline/db';
import { createTestDatabase } from '@hookline/db/testing';
import { deleteQueueKeys, newQueuePrefix, testRedisUrl } from '@hookline/queue/testing';
import { loadConfig } from './config.js';
import type { ApiLimits } from './limit-rules.js';
import { createApp } from './create-app.js';
import { DeliveryQueueService } from './queue.module.js';

/** A management request, authorized unless `authorization` says otherwise. */
function managementClient(baseUrl: string, apiKey: string) {
  return async (
    method: string,
    path: string,
    body?: unknown,
    authorization: string | null = `Bearer ${apiKey}`,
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

const unlimited = { capacity: 1_000_000, perSecond: 1_000_000 };

/** Out of the way of other tests, which all come from one address. */
const NO_LIMITS: ApiLimits = {
  unknownIngestToken: unlimited,
  ingest: unlimited,
  failedApiKey: unlimited,
  apiKeyRequests: unlimited,
  userRequests: unlimited,
};

/** The real application over real HTTP, on a throwaway Postgres database. */
export async function startTestApp(env: NodeJS.ProcessEnv = {}, limits: Partial<ApiLimits> = {}) {
  const database = await createTestDatabase();
  const dashboardKeys = generateKeyPairSync('ed25519');
  const loaded = loadConfig({
    DATABASE_URL: database.url,
    REDIS_URL: testRedisUrl(),
    QUEUE_PREFIX: newQueuePrefix(),
    SECRET_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    PUBLIC_BASE_URL: 'https://hooks.example.test',
    DASHBOARD_TOKEN_PUBLIC_KEY: dashboardKeys.publicKey
      .export({ format: 'der', type: 'spki' })
      .toString('base64'),
    ...env,
  });
  const config = { ...loaded, limits: { ...NO_LIMITS, ...limits } };
  const app = await createApp(config, false);
  await app.listen(0, '127.0.0.1');
  const baseUrl = await app.getUrl();

  /** A new API key of a workspace, made as the local command makes one. */
  const newApiKey = async (workspaceId: string) =>
    (await insertApiKey(database.db, { workspaceId, name: 'test', createdBy: null })).key;
  const apiKey = await newApiKey(DEFAULT_WORKSPACE_ID);
  /** A management request, with the default workspace's key unless told otherwise. */
  const call = managementClient(baseUrl, apiKey);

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

  /** The dashboard's half of the token key pair. */
  const dashboardPrivateKey = dashboardKeys.privateKey;
  const db = database.db;
  return {
    app,
    db,
    config,
    baseUrl,
    apiKey,
    newApiKey,
    call,
    queueReady,
    stop,
    dashboardPrivateKey,
  };
}
