/**
 * A real API and worker on a throwaway database, with seeded data, for the browser
 * tests. It prints one line, `E2E_STACK <json>`, and runs until its standard input
 * closes, which also works on Windows and when the parent dies.
 *
 * The control port lets a test change a delivery behind a page's back.
 */
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAuthLogin, createDatabase, seedLocalDevUser } from '@hookline/db';
import { testRedisUrl } from '@hookline/queue/testing';
import { loadConfig } from '@hookline/worker/config';
import { startDeliveryRuntime } from '@hookline/worker/runtime';
import { startReceiver } from '@hookline/worker/testing';
import { sql } from 'drizzle-orm';
import { startTestApp } from '../test-app.js';

/** Markup that must stay text wherever the dashboard shows it. */
const HOSTILE = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script>';
const SIGNING_SECRET = 'e2e-provider-signing-secret';

const good = await startReceiver((response) => {
  response.writeHead(200).end(`ok ${HOSTILE}`);
});
const bad = await startReceiver((response) => {
  response.writeHead(500).end(`broken ${HOSTILE}`);
});
const targets = {
  NODE_ENV: 'test',
  DELIVERY_ALLOWED_PRIVATE_TARGETS: `${good.target},${bad.target}`,
};
// The made-up GitHub ID of the owner in e2e/people.mjs, which this cannot import.
const app = await startTestApp({ ...targets, DEFAULT_WORKSPACE_OWNER_GITHUB_ID: '3000001' });
await app.queueReady();
// For the dashboard that has the local development sign-in on. The other one has it
// off, and must not let this user in.
await seedLocalDevUser(app.db);

// The dashboard's database login, made for this run only and dropped at the end. Roles
// belong to the whole server, so no real one is touched.
const authLogin = {
  name: `test_e2e_${randomBytes(6).toString('hex')}`,
  password: randomBytes(24).toString('hex'),
};
await createAuthLogin(app.config.databaseUrl, authLogin);
const authUrl = new URL(app.config.databaseUrl);
authUrl.username = authLogin.name;
authUrl.password = authLogin.password;

async function create<T = { id: string }>(path: string, body?: unknown): Promise<T> {
  const response = await app.call('POST', path, body);
  if (response.status >= 300) {
    throw new Error(`${path}: ${String(response.status)} ${response.text}`);
  }
  return response.body as T;
}

/** A source with one route to a new destination. */
async function pair(name: string, url: string) {
  const source = await create<{ id: string; ingestUrl: string }>('/sources', {
    name: `${name} source`,
    provider: 'github',
    signingSecret: SIGNING_SECRET,
  });
  const destination = await create('/destinations', { name, url });
  const route = await create('/routes', { sourceId: source.id, destinationId: destination.id });
  const ingestPath = new URL(source.ingestUrl).pathname;
  const send = async (type: string, body: string, extra: Record<string, string> = {}) => {
    const response = await fetch(`${app.baseUrl}${ingestPath}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': type,
        'x-github-delivery': randomUUID(),
        'x-hub-signature-256': `sha256=${createHmac('sha256', SIGNING_SECRET).update(body).digest('hex')}`,
        ...extra,
      },
      body,
    });
    if (!response.ok) throw new Error(`ingest: ${String(response.status)}`);
  };
  return { sourceId: source.id, destinationId: destination.id, routeId: route.id, send };
}

const deliveriesOf = async (destinationId: string) => {
  const { rows } = await app.db.execute<{ id: string }>(
    sql`SELECT id FROM deliveries WHERE destination_id = ${destinationId} ORDER BY created_at, id`,
  );
  return rows.map((row) => row.id);
};

const kill = (deliveryId: string) =>
  app.db.execute(sql`
    UPDATE deliveries SET status = 'dead', dead_at = now(), dead_reason = 'attempts_exhausted',
      next_attempt_at = NULL, locked_until = NULL
    WHERE id = ${deliveryId}`);

/** Dead deliveries of a paused destination, so that a replayed one stays pending. */
async function deadLetters(name: string, count: number) {
  const created = await pair(name, good.url);
  await create(`/destinations/${created.destinationId}/pause`);
  for (let i = 0; i < count; i++) await created.send('push', `{"n":${String(i)}}`);
  const ids = await deliveriesOf(created.destinationId);
  for (const id of ids) await kill(id);
  return { ...created, ids };
}

const accepts = await pair(`Accepts ${HOSTILE}`, good.url);
const failing = await pair('Always fails', bad.url);
const worker = startDeliveryRuntime(
  loadConfig({
    DATABASE_URL: app.config.databaseUrl,
    REDIS_URL: testRedisUrl(),
    QUEUE_PREFIX: app.config.queuePrefix,
    SECRET_ENCRYPTION_KEY: app.config.secretEncryptionKey.toString('base64'),
    PUBLIC_BASE_URL: app.config.publicBaseUrl,
    SWEEP_INTERVAL_MS: '500',
    ...targets,
  }),
);
await accepts.send(HOSTILE, JSON.stringify({ html: HOSTILE }), { 'x-evil': HOSTILE });
await failing.send('push', '{"fails":true}');

const replayOne = await deadLetters('Replay one', 1);
const stale = await deadLetters('Replay stale', 1);
const bulk = await deadLetters('Bulk target', 3);
const toPause = await create('/destinations', { name: 'To pause', url: good.url });
const routed = await pair('Route to delete', good.url);

// Waits for the hostile delivery, so that its attempt is there to look at.
const deadline = Date.now() + 60_000;
for (;;) {
  const { rows } = await app.db.execute<{ status: string }>(
    sql`SELECT status FROM deliveries WHERE destination_id = ${accepts.destinationId}`,
  );
  if (rows[0]?.status === 'delivered') break;
  if (Date.now() > deadline) throw new Error('The seeded delivery was not delivered');
  await new Promise((resolve) => setTimeout(resolve, 100));
}

const control = createServer((request, response) => {
  const [, action, id = ''] = (request.url ?? '').split('/');
  const run = async () => {
    if (action === 'advance') {
      // As if the delivery had run and died again since a page was loaded.
      await app.db.execute(
        sql`UPDATE deliveries SET attempt_count = attempt_count + 1 WHERE id = ${id}`,
      );
      return {};
    }
    if (action === 'late-death') {
      // One more delivery of the bulk destination dies now.
      const before = new Set(await deliveriesOf(bulk.destinationId));
      await bulk.send('push', '{"late":true}');
      const late = (await deliveriesOf(bulk.destinationId)).find((found) => !before.has(found));
      if (!late) throw new Error('No new delivery');
      await kill(late);
      return { id: late };
    }
    throw new Error('Unknown action');
  };
  run().then(
    (body) => response.writeHead(200).end(JSON.stringify(body)),
    (error: unknown) => response.writeHead(500).end(String(error)),
  );
});
await new Promise<void>((resolve) => control.listen(0, '127.0.0.1', resolve));

process.stdout.write(
  `E2E_STACK ${JSON.stringify({
    apiUrl: app.baseUrl,
    apiKey: app.apiKey,
    authDatabaseUrl: authUrl.toString(),
    dashboardPrivateKey: app.dashboardPrivateKey
      .export({ format: 'der', type: 'pkcs8' })
      .toString('base64'),
    controlUrl: `http://127.0.0.1:${String((control.address() as AddressInfo).port)}`,
    receiverUrl: good.url,
    seed: {
      hostile: HOSTILE,
      replayOne: { destinationId: replayOne.destinationId, deliveryId: replayOne.ids[0] },
      stale: { destinationId: stale.destinationId, deliveryId: stale.ids[0] },
      bulk: { destinationId: bulk.destinationId, deliveryIds: bulk.ids },
      toPause: { destinationId: toPause.id },
      routed: { routeId: routed.routeId },
    },
  })}\n`,
);

await new Promise((resolve) => {
  process.stdin.on('end', resolve).on('close', resolve).resume();
});
control.close();
await worker.stop();
await app.stop();
const { pool } = createDatabase(process.env['DATABASE_URL'] ?? '', { max: 1 });
await pool.query(`DROP ROLE ${authLogin.name}`);
await pool.end();
await good.close();
await bad.close();
process.exit(0);
