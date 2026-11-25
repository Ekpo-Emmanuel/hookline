import { randomUUID } from 'node:crypto';
import { deliveryAttempts } from '@hookline/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApp } from './test-app.js';
import {
  createDelivery,
  createDestination,
  createEvent,
  createSource,
  createWorkspace,
} from './testing/seed.js';

let app: Awaited<ReturnType<typeof startTestApp>>;

beforeAll(async () => {
  app = await startTestApp();
});

afterAll(async () => {
  await app.stop();
});

interface Item {
  id: string;
}
interface Page {
  items: Item[];
  nextCursor: string | null;
}

async function get<T = Page>(path: string): Promise<T> {
  const response = await app.admin('GET', path);
  expect(response.status, response.text).toBe(200);
  return response.body as T;
}

const ids = (page: Page) => page.items.map((item) => item.id);

/** Follows cursors to the end. */
async function allPages(path: string, between?: () => Promise<unknown>): Promise<string[]> {
  const seen: string[] = [];
  let cursor: string | null = null;
  for (let guard = 0; guard < 100; guard++) {
    const page: Page = await get(`${path}${cursor ? `&cursor=${cursor}` : ''}`);
    seen.push(...ids(page));
    if (!page.nextCursor) return seen;
    cursor = page.nextCursor;
    await between?.();
  }
  throw new Error('Pagination did not end');
}

const pair = async () => ({
  sourceId: await createSource(app.db),
  destinationId: await createDestination(app.db),
});

/** Within one millisecond, so that only microseconds tell most of them apart. */
const TIMES = [
  '2026-03-01T10:00:00.000001Z',
  '2026-03-01T10:00:00.000002Z',
  '2026-03-01T10:00:00.000002Z',
  '2026-03-01T10:00:00.000002Z',
  '2026-03-01T10:00:00.000999Z',
];

describe('delivery pagination', () => {
  async function seed() {
    const { sourceId, destinationId } = await pair();
    const created: string[] = [];
    for (const createdAt of TIMES) {
      created.push(await createDelivery(app.db, { sourceId, destinationId, createdAt }));
    }
    return { sourceId, destinationId, created };
  }

  /** Newest first, with the ID breaking ties. UUIDv7 IDs rise in creation order. */
  const expected = (created: string[]) => {
    const [first, second, third, fourth, fifth] = created;
    return [fifth, ...[second, third, fourth].sort().reverse(), first];
  };

  it.each([1, 2, 3, 100])('returns every row once, in order, with pages of %i', async (limit) => {
    const { destinationId, created } = await seed();

    const seen = await allPages(
      `/deliveries?destinationId=${destinationId}&limit=${String(limit)}`,
    );

    expect(seen).toEqual(expected(created));
  });

  it('neither repeats nor skips rows while new ones arrive', async () => {
    const { sourceId, destinationId, created } = await seed();

    const seen = await allPages(`/deliveries?destinationId=${destinationId}&limit=2`, () =>
      createDelivery(app.db, { sourceId, destinationId }),
    );

    expect(seen).toEqual(expected(created));
  });

  it.each([
    ['garbage', 'not-a-cursor'],
    ['an impossible time', { o: 'deliveries:created', t: '2026-13-45T00:00:00.000000Z' }],
    ['a time without microseconds', { o: 'deliveries:created', t: '2026-01-01T00:00:00Z' }],
    ['another list', { o: 'events', t: '2026-01-01T00:00:00.000000Z' }],
    ['another order', { o: 'deliveries:died', t: '2026-01-01T00:00:00.000000Z' }],
  ])('refuses a cursor made of %s', async (_name, content) => {
    const cursor =
      typeof content === 'string'
        ? content
        : Buffer.from(JSON.stringify({ ...content, id: randomUUID() })).toString('base64url');

    expect((await app.admin('GET', `/deliveries?cursor=${cursor}`)).status).toBe(400);
  });
});

describe('delivery filters', () => {
  it('filter by status, destination, source, event type and creation time', async () => {
    const a = await pair();
    const b = await pair();
    const type = `type.${randomUUID()}`;
    const dead = await createDelivery(app.db, {
      ...a,
      status: 'dead',
      createdAt: '2026-04-01T00:00:00Z',
    });
    const delivered = await createDelivery(app.db, {
      ...a,
      status: 'delivered',
      eventType: type,
      createdAt: '2026-04-02T00:00:00Z',
    });
    const other = await createDelivery(app.db, { ...b, createdAt: '2026-04-03T00:00:00Z' });
    const find = async (query: string) => ids(await get(`/deliveries?${query}`));

    expect(await find(`destinationId=${a.destinationId}`)).toEqual([delivered, dead]);
    expect(await find(`sourceId=${b.sourceId}`)).toEqual([other]);
    expect(await find(`destinationId=${a.destinationId}&status=dead`)).toEqual([dead]);
    expect(await find(`eventType=${type}`)).toEqual([delivered]);
    // from is inclusive and to exclusive.
    expect(await find('from=2026-04-02T00:00:00Z&to=2026-04-03T00:00:00Z')).toEqual([delivered]);
    expect(await find('from=2026-04-02T02:00:00%2B02:00&to=2026-04-02T00:00:01Z')).toEqual([
      delivered,
    ]);
  });

  it('list the dead-letter queue by time of death', async () => {
    const target = await pair();
    const diedLast = await createDelivery(app.db, {
      ...target,
      status: 'dead',
      createdAt: '2026-05-01T00:00:00Z',
      deadAt: '2026-05-09T00:00:00Z',
    });
    const diedFirst = await createDelivery(app.db, {
      ...target,
      status: 'dead',
      createdAt: '2026-05-02T00:00:00Z',
      deadAt: '2026-05-03T00:00:00Z',
    });
    const base = `/deliveries?status=dead&destinationId=${target.destinationId}`;

    expect(ids(await get(base))).toEqual([diedFirst, diedLast]);
    expect(await allPages(`${base}&sort=died&limit=1`)).toEqual([diedLast, diedFirst]);
    expect(ids(await get(`${base}&deadFrom=2026-05-04T00:00:00Z`))).toEqual([diedLast]);
    expect(ids(await get(`${base}&deadTo=2026-05-04T00:00:00Z`))).toEqual([diedFirst]);
  });

  it.each([
    'sort=died',
    'deadFrom=2026-01-01T00:00:00Z',
    'status=pending&sort=died',
    'status=failed',
    'destinationId=1',
    'from=yesterday',
    'from=2026-01-01T00:00:00',
    'limit=0',
    'limit=101',
    'destination=typo',
    'status=dead&status=pending',
    'eventType=a%00b',
  ])('refuse %s', async (query) => {
    expect((await app.admin('GET', `/deliveries?${query}`)).status).toBe(400);
  });
});

describe('delivery detail', () => {
  it('pages through the attempt history, newest first', async () => {
    const target = await pair();
    const id = await createDelivery(app.db, { ...target, attemptCount: 3 });
    for (const attemptNumber of [1, 2, 3]) {
      await app.db.insert(deliveryAttempts).values({ deliveryId: id, attemptNumber });
    }
    interface Detail {
      id: string;
      destinationUrl: string;
      attempts: { items: { attemptNumber: number }[]; nextBefore: number | null };
    }
    const numbers = (detail: Detail) => detail.attempts.items.map((a) => a.attemptNumber);

    const first = await get<Detail>(`/deliveries/${id}?attemptsLimit=2`);
    const second = await get<Detail>(
      `/deliveries/${id}?attemptsLimit=2&attemptsBefore=${String(first.attempts.nextBefore)}`,
    );

    expect(first).toMatchObject({ id, destinationUrl: 'https://example.com/hook' });
    expect([numbers(first), numbers(second)]).toEqual([[3, 2], [1]]);
    expect(second.attempts.nextBefore).toBeNull();
  });

  it('returns 404 for an unknown delivery and 400 for a bad ID', async () => {
    expect((await app.admin('GET', `/deliveries/${randomUUID()}`)).status).toBe(404);
    expect((await app.admin('GET', '/deliveries/1')).status).toBe(400);
  });
});

describe('delivery counts', () => {
  it('count by status within the window', async () => {
    const target = await pair();
    const at = (createdAt: string, status: 'pending' | 'delivered' | 'dead') =>
      createDelivery(app.db, { ...target, status, createdAt });
    await at('2026-06-01T00:00:00Z', 'pending');
    await at('2026-06-02T00:00:00Z', 'dead');
    await at('2026-06-03T00:00:00Z', 'dead');
    await at('2026-06-20T00:00:00Z', 'delivered');
    await createDelivery(app.db, { ...target });
    const scope = `destinationId=${target.destinationId}`;

    const june = await get<{ counts: unknown }>(
      `/deliveries/stats?${scope}&from=2026-06-01T00:00:00Z&to=2026-06-08T00:00:00Z`,
    );
    const lastDay = await get<{ counts: unknown }>(`/deliveries/stats?${scope}`);

    expect(june.counts).toEqual({ pending: 1, delivered: 0, dead: 2 });
    // The default window is the last 24 hours.
    expect(lastDay.counts).toEqual({ pending: 1, delivered: 0, dead: 0 });
  });

  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

  it.each([
    ['exactly 7 days', () => 'from=2026-06-01T00:00:00Z&to=2026-06-08T00:00:00Z', 200],
    ['only a recent from', () => `from=${daysAgo(6)}`, 200],
    ['only a to, which implies the 24 hours before it', () => 'to=2026-06-02T00:00:00Z', 200],
    // Without "to" the window ends now, so an old "from" alone is too wide.
    ['only a from 8 days ago', () => `from=${daysAgo(8)}`, 400],
    ['a year', () => 'from=2025-06-01T00:00:00Z&to=2026-06-01T00:00:00Z', 400],
  ])('limit the window: %s', async (_name, query, status) => {
    expect((await app.admin('GET', `/deliveries/stats?${query()}`)).status).toBe(status);
  });

  it.each([
    'from=2026-06-01T00:00:00Z&to=2026-06-08T00:00:01Z',
    'from=2026-06-02T00:00:00Z&to=2026-06-01T00:00:00Z',
    'status=dead',
  ])('refuse %s', async (query) => {
    expect((await app.admin('GET', `/deliveries/stats?${query}`)).status).toBe(400);
  });
});

describe('events', () => {
  it('are listed without bodies, filtered and paginated', async () => {
    const sourceId = await createSource(app.db);
    const created: string[] = [];
    for (const receivedAt of TIMES) {
      created.push(await createEvent(app.db, { sourceId, receivedAt }));
    }
    const special = await createEvent(app.db, {
      sourceId,
      eventType: 'special',
      receivedAt: '2026-02-01T00:00:00Z',
    });

    const seen = await allPages(`/events?sourceId=${sourceId}&limit=2`);

    expect(seen).toHaveLength(6);
    expect(new Set(seen)).toEqual(new Set([...created, special]));
    expect(seen[0]).toBe(created[4]);
    expect(ids(await get(`/events?sourceId=${sourceId}&eventType=special`))).toEqual([special]);
    expect(ids(await get(`/events?sourceId=${sourceId}&to=2026-02-02T00:00:00Z`))).toEqual([
      special,
    ]);
    const list = await app.admin('GET', `/events?sourceId=${sourceId}`);
    expect(list.text).not.toContain('rawBody');
    expect(list.text).not.toContain('x-test');
  });

  it('show headers, the exact body and deliveries in detail', async () => {
    const target = await pair();
    const eventId = await createEvent(app.db, target);
    const deliveryId = await createDelivery(app.db, { ...target, eventId });

    const detail = await get<Record<string, unknown>>(`/events/${eventId}`);

    expect(detail).toMatchObject({
      headers: { 'x-test': 'yes' },
      rawBodyBase64: Buffer.from([0x7b, 0x00, 0xff, 0x7d]).toString('base64'),
      rawBodyBytes: 4,
      deliveries: [{ id: deliveryId, status: 'pending' }],
      moreDeliveries: false,
    });
  });
});

describe('workspace scope', () => {
  it("never shows another workspace's rows", async () => {
    const other = await createWorkspace(app.db);
    const theirs = {
      sourceId: await createSource(app.db, other),
      destinationId: await createDestination(app.db, other),
    };
    const theirEvent = await createEvent(app.db, theirs);
    const hidden = await createDelivery(app.db, { ...theirs, eventId: theirEvent });
    // The database allows these mixed pairs, so the queries must exclude both.
    const mine = await pair();
    const mineToTheirs = await createDelivery(app.db, {
      sourceId: mine.sourceId,
      destinationId: theirs.destinationId,
    });
    const theirsToMine = await createDelivery(app.db, {
      sourceId: theirs.sourceId,
      destinationId: mine.destinationId,
    });

    for (const id of [hidden, mineToTheirs, theirsToMine]) {
      expect((await app.admin('GET', `/deliveries/${id}`)).status).toBe(404);
    }
    expect((await app.admin('GET', `/events/${theirEvent}`)).status).toBe(404);
    expect(ids(await get(`/deliveries?destinationId=${theirs.destinationId}`))).toEqual([]);
    expect(ids(await get(`/deliveries?sourceId=${theirs.sourceId}`))).toEqual([]);
    expect(ids(await get(`/events?sourceId=${theirs.sourceId}`))).toEqual([]);
    const stats = await get<{ counts: unknown }>(
      `/deliveries/stats?destinationId=${theirs.destinationId}`,
    );
    expect(stats.counts).toEqual({ pending: 0, delivered: 0, dead: 0 });
    // A cursor is only a position. It does not widen what can be seen.
    const cursor = Buffer.from(
      JSON.stringify({ o: 'events', t: '2999-01-01T00:00:00.000000Z', id: theirEvent }),
    ).toString('base64url');
    expect(ids(await get(`/events?sourceId=${theirs.sourceId}&cursor=${cursor}`))).toEqual([]);
  });

  it.each(['/deliveries', '/deliveries/stats', '/events', `/events/${randomUUID()}`])(
    'requires the admin key for %s',
    async (path) => {
      expect((await app.admin('GET', path, undefined, null)).status).toBe(401);
    },
  );
});
