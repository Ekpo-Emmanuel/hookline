import { createHmac, randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { deliveries, events } from '@hookline/db';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApp } from '../test-app.js';
import { createWorkspace } from '../testing/seed.js';

const MAX_BODY_BYTES = 2048;
const secret = 'test-signing-secret';

let app: Awaited<ReturnType<typeof startTestApp>>;

beforeAll(async () => {
  app = await startTestApp({ INGEST_MAX_BODY_BYTES: String(MAX_BODY_BYTES) });
});

afterAll(async () => {
  await app.stop();
});

type Provider = 'github' | 'stripe';

async function create<T>(path: string, body: unknown, key = app.apiKey): Promise<T> {
  const response = await app.call('POST', path, body, `Bearer ${key}`);
  expect(response.status).toBe(201);
  return response.body as T;
}

/**
 * A source with `routeCount` routes, each to its own destination. Each gets its own
 * workspace, so that no quota is reached.
 */
async function createSource(provider: Provider, routeCount = 1, signingSecret?: string) {
  const key = await app.newApiKey(await createWorkspace(app.db));
  const source = await create<{ id: string; ingestUrl: string }>(
    '/sources',
    { name: 'source', provider, signingSecret: signingSecret ?? secret },
    key,
  );
  const destinationIds: string[] = [];
  for (let index = 0; index < routeCount; index++) {
    const destination = await create<{ id: string }>(
      '/destinations',
      { name: `destination ${String(index)}`, url: 'https://example.com/hook' },
      key,
    );
    await create('/routes', { sourceId: source.id, destinationId: destination.id }, key);
    destinationIds.push(destination.id);
  }
  return { id: source.id, path: new URL(source.ingestUrl).pathname, destinationIds, key };
}

const hmac = (...parts: (string | Buffer)[]) => {
  const digest = createHmac('sha256', secret);
  for (const part of parts) digest.update(part);
  return digest.digest('hex');
};

const githubHeaders = (body: string | Buffer, deliveryId: string = randomUUID()) => ({
  'content-type': 'application/json',
  'x-github-event': 'push',
  'x-github-delivery': deliveryId,
  'x-hub-signature-256': `sha256=${hmac(body)}`,
});

const stripeHeaders = (body: string | Buffer, timestamp = Math.floor(Date.now() / 1000)) => ({
  'content-type': 'application/json',
  'stripe-signature': `t=${String(timestamp)},v1=${hmac(`${String(timestamp)}.`, body)}`,
});

async function post(path: string, body: string | Buffer, headers: Record<string, string>) {
  const response = await fetch(`${app.baseUrl}${path}`, {
    method: 'POST',
    headers,
    body: typeof body === 'string' ? body : new Uint8Array(body),
  });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as unknown };
}

const eventsOf = (sourceId: string) =>
  app.db.select().from(events).where(eq(events.sourceId, sourceId));

const deliveriesOf = (sourceId: string) =>
  app.db
    .select({
      destinationId: deliveries.destinationId,
      status: deliveries.status,
      attemptCount: deliveries.attemptCount,
      nextAttemptAt: deliveries.nextAttemptAt,
      receivedAt: events.receivedAt,
    })
    .from(deliveries)
    .innerJoin(events, eq(deliveries.eventId, events.id))
    .where(eq(events.sourceId, sourceId));

async function expectNothingStored(sourceId: string) {
  expect(await eventsOf(sourceId)).toEqual([]);
  expect(await deliveriesOf(sourceId)).toEqual([]);
}

const accepted = { received: true, duplicate: false };
const duplicate = { received: true, duplicate: true };

describe('accepting events', () => {
  it('stores a GitHub event byte for byte, without parsing it', async () => {
    const source = await createSource('github');
    // Odd spacing, a NUL and invalid UTF-8: any re-serialization would change it.
    const body = Buffer.concat([Buffer.from('{ "a" :1}\r\n'), Buffer.from([0x00, 0xff, 0xfe])]);

    const response = await post(source.path, body, {
      ...githubHeaders(body, 'delivery-1'),
      authorization: 'Bearer do-not-store',
      cookie: 'session=do-not-store',
    });

    expect(response).toEqual({ status: 200, body: accepted });
    const [event, ...rest] = await eventsOf(source.id);
    expect(rest).toEqual([]);
    expect(event).toMatchObject({ providerEventId: 'delivery-1', eventType: 'push' });
    expect(event?.rawBody.equals(body)).toBe(true);
    expect(event?.headers).toHaveProperty('x-hub-signature-256');
    expect(JSON.stringify(event?.headers)).not.toContain('do-not-store');
  });

  it('takes the Stripe event ID and type from the body', async () => {
    const source = await createSource('stripe');
    const body = '{"id":"evt_123","type":"invoice.paid"}';

    const response = await post(source.path, body, stripeHeaders(body));

    expect(response).toEqual({ status: 200, body: accepted });
    expect(await eventsOf(source.id)).toMatchObject([
      { providerEventId: 'evt_123', eventType: 'invoice.paid' },
    ]);
  });

  it('accepts a form-encoded GitHub body', async () => {
    const source = await createSource('github');
    const body = 'payload=%7B%22a%22%3A1%7D';

    const response = await post(source.path, body, {
      ...githubHeaders(body),
      'content-type': 'application/x-www-form-urlencoded',
    });

    expect(response.status).toBe(200);
    expect((await eventsOf(source.id))[0]?.rawBody.toString()).toBe(body);
  });
});

describe('fan-out', () => {
  it('creates one pending, due delivery per matching route', async () => {
    const source = await createSource('github', 3);
    // Routes of another source must not match.
    await createSource('github', 2);
    const body = '{}';

    await post(source.path, body, githubHeaders(body));

    const created = await deliveriesOf(source.id);
    expect(created.map((delivery) => delivery.destinationId).sort()).toEqual(
      [...source.destinationIds].sort(),
    );
    for (const delivery of created) {
      expect(delivery).toMatchObject({ status: 'pending', attemptCount: 0 });
      // now() is the same for every statement in the transaction.
      expect(delivery.nextAttemptAt).toEqual(delivery.receivedAt);
    }
  });

  it('stores an event that has no routes', async () => {
    const source = await createSource('github', 0);
    const body = '{}';

    expect((await post(source.path, body, githubHeaders(body))).status).toBe(200);

    expect(await eventsOf(source.id)).toHaveLength(1);
    expect(await deliveriesOf(source.id)).toEqual([]);
  });

  it('keeps neither event nor deliveries if creating a delivery fails', async () => {
    const source = await createSource('github', 2);
    const body = '{}';
    const headers = githubHeaders(body);
    await app.db.execute(sql`
      CREATE FUNCTION fail_delivery() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'injected failure'; END $$`);
    await app.db.execute(sql`
      CREATE TRIGGER fail_delivery BEFORE INSERT ON deliveries
      FOR EACH ROW EXECUTE FUNCTION fail_delivery()`);

    try {
      // 5xx, so that the provider sees a failure.
      expect((await post(source.path, body, headers)).status).toBe(500);
      await expectNothingStored(source.id);
    } finally {
      await app.db.execute(sql`DROP FUNCTION fail_delivery() CASCADE`);
    }

    // The same request is not mistaken for a duplicate afterwards.
    expect(await post(source.path, body, headers)).toEqual({ status: 200, body: accepted });
    expect(await deliveriesOf(source.id)).toHaveLength(2);
  });
});

describe('duplicates', () => {
  it('stores a repeated event once and creates nothing the second time', async () => {
    const source = await createSource('github', 2);
    const body = '{}';
    const headers = githubHeaders(body);

    const first = await post(source.path, body, headers);
    const second = await post(source.path, body, headers);

    expect(first).toEqual({ status: 200, body: accepted });
    expect(second).toEqual({ status: 200, body: duplicate });
    expect(await eventsOf(source.id)).toHaveLength(1);
    expect(await deliveriesOf(source.id)).toHaveLength(2);
  });

  it('stores one of many concurrent duplicates', async () => {
    const source = await createSource('stripe', 2);
    const body = '{"id":"evt_race","type":"invoice.paid"}';
    const headers = stripeHeaders(body);

    const responses = await Promise.all(
      Array.from({ length: 20 }, () => post(source.path, body, headers)),
    );

    expect(responses.map((response) => response.status)).toEqual(Array(20).fill(200));
    const bodies = responses.map((response) => response.body as typeof accepted);
    expect(bodies.filter((result) => !result.duplicate)).toHaveLength(1);
    expect(await eventsOf(source.id)).toHaveLength(1);
    expect(await deliveriesOf(source.id)).toHaveLength(2);
  });

  it('does not add deliveries for a route created after the event', async () => {
    const source = await createSource('github', 1);
    const body = '{}';
    const headers = githubHeaders(body);
    await post(source.path, body, headers);
    const destination = await create<{ id: string }>(
      '/destinations',
      { name: 'late', url: 'https://example.com/late' },
      source.key,
    );
    await create('/routes', { sourceId: source.id, destinationId: destination.id }, source.key);

    await post(source.path, body, headers);

    expect(await deliveriesOf(source.id)).toHaveLength(1);
  });

  // The documented limit: GitHub does not sign the delivery header.
  it('treats the same GitHub body with another delivery header as a new event', async () => {
    const source = await createSource('github');
    const body = '{}';

    await post(source.path, body, githubHeaders(body, 'first'));
    await post(source.path, body, githubHeaders(body, 'changed'));

    expect(await eventsOf(source.id)).toHaveLength(2);
  });
});

describe('rejected requests', () => {
  it('returns 404 for an unknown token', async () => {
    const body = '{}';

    const response = await post('/i/unknown-token', body, githubHeaders(body));

    expect(response.status).toBe(404);
  });

  it.each<[string, Provider, (body: string) => Record<string, string>]>([
    ['a bad GitHub signature', 'github', (body) => githubHeaders(`${body} `)],
    ['no GitHub signature', 'github', () => ({ 'x-github-delivery': 'a' })],
    ['a bad Stripe signature', 'stripe', (body) => stripeHeaders(`${body} `)],
    ['no Stripe signature', 'stripe', () => ({})],
    [
      'an expired Stripe timestamp',
      'stripe',
      (body) => stripeHeaders(body, Math.floor(Date.now() / 1000) - 600),
    ],
  ])('returns 401 for %s and stores nothing', async (_name, provider, headers) => {
    const source = await createSource(provider);
    const body = '{"id":"evt_1","type":"invoice.paid"}';

    const response = await post(source.path, body, headers(body));

    expect(response).toEqual({
      status: 401,
      body: { statusCode: 401, message: 'Unauthorized' },
    });
    await expectNothingStored(source.id);
  });

  it('returns 401 until the signing secret is set, then accepts', async () => {
    const source = await create<{ id: string; ingestUrl: string }>('/sources', {
      name: 'no secret yet',
      provider: 'github',
    });
    const path = new URL(source.ingestUrl).pathname;
    const body = '{}';

    expect((await post(path, body, githubHeaders(body))).status).toBe(401);
    await expectNothingStored(source.id);

    await app.call('PUT', `/sources/${source.id}/signing-secret`, { signingSecret: secret });
    expect((await post(path, body, githubHeaders(body))).status).toBe(200);
  });

  it('verifies with the secret of the source that owns the token', async () => {
    const source = await createSource('github', 1, 'another-secret');
    const body = '{}';

    expect((await post(source.path, body, githubHeaders(body))).status).toBe(401);
    await expectNothingStored(source.id);
  });

  it.each([
    ['is not JSON', 'not json'],
    ['is not an object', '[]'],
    ['has no ID', '{"type":"invoice.paid"}'],
    ['has no type', '{"id":"evt_1"}'],
    ['has a numeric ID', '{"id":1,"type":"invoice.paid"}'],
    ['has a NUL in the ID', '{"id":"a\\u0000b","type":"invoice.paid"}'],
    ['has an oversized ID', JSON.stringify({ id: 'a'.repeat(256), type: 'x' })],
  ])('returns 400 for a signed Stripe body that %s', async (_name, body) => {
    const source = await createSource('stripe');

    expect((await post(source.path, body, stripeHeaders(body))).status).toBe(400);
    await expectNothingStored(source.id);
  });

  it.each(['x-github-delivery', 'x-github-event'] as const)(
    'returns 400 for a signed GitHub request without %s',
    async (name) => {
      const source = await createSource('github');
      const body = '{}';
      const headers = Object.fromEntries(
        Object.entries(githubHeaders(body)).filter(([key]) => key !== name),
      );

      expect((await post(source.path, body, headers)).status).toBe(400);
      await expectNothingStored(source.id);
    },
  );
});

describe('body limits', () => {
  it('accepts a body of exactly the limit', async () => {
    const source = await createSource('github');
    const body = 'a'.repeat(MAX_BODY_BYTES);

    expect((await post(source.path, body, githubHeaders(body))).status).toBe(200);
  });

  // Mixed-case and trailing-slash paths reach the same route, so they need the parser.
  it.each([
    (path: string) => path,
    (path: string) => `${path}/`,
    (path: string) => path.replace('/i/', '/I/'),
  ])('returns 413 above the limit and stores nothing', async (variant) => {
    const source = await createSource('github');
    const body = 'a'.repeat(MAX_BODY_BYTES + 1);

    const response = await post(variant(source.path), body, githubHeaders(body));

    expect(response).toEqual({
      status: 413,
      body: { statusCode: 413, message: 'Request body too large' },
    });
    await expectNothingStored(source.id);
  });

  it('returns 413 before looking up the token', async () => {
    const response = await post('/i/unknown', 'a'.repeat(MAX_BODY_BYTES + 1), {});

    expect(response.status).toBe(413);
  });

  it('returns 415 for a compressed body', async () => {
    const source = await createSource('github');
    const body = gzipSync('{}');

    const response = await post(source.path, body, {
      ...githubHeaders(body),
      'content-encoding': 'gzip',
    });

    expect(response.status).toBe(415);
    await expectNothingStored(source.id);
  });

  it('does not apply the raw parser to the management API', async () => {
    const response = await app.call('POST', '/sources', { name: 'json', provider: 'github' });

    expect(response.status).toBe(201);
  });
});
