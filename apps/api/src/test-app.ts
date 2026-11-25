import { randomBytes } from 'node:crypto';
import { createTestDatabase } from '@hookline/db/testing';
import { loadConfig } from './config.js';
import { createApp } from './create-app.js';

/** The real application over real HTTP, on a throwaway Postgres database. */
export async function startTestApp(env: NodeJS.ProcessEnv = {}) {
  const database = await createTestDatabase();
  const adminApiKey = randomBytes(32).toString('hex');
  const config = loadConfig({
    DATABASE_URL: database.url,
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
  };

  return { db: database.db, config, baseUrl, admin, stop };
}
