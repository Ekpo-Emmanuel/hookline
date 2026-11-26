/** What the pages call: no request without a session, and no ID that is not a UUID. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getDeliveries,
  getDelivery,
  getDestinations,
  getEvent,
  getEvents,
  getRoutes,
  getSources,
  getStats,
} from './api';
import { BODY_LIMIT_BYTES } from './untrusted';

const session = { valid: true };

vi.mock('server-only', () => ({}));
vi.mock('./api-access', () => ({
  apiAccess: () =>
    Promise.resolve({ ok: true, config: { baseUrl: 'http://127.0.0.1:3000', token: 't' } }),
}));
vi.mock('./auth', () => ({
  requireSession: () =>
    session.valid ? Promise.resolve() : Promise.reject(new Error('redirect:/login')),
}));

const ID = '0199b0a0-1111-7222-8333-944455556666';
const fetched = vi.fn<(url: string) => Promise<Response>>();

beforeEach(() => {
  session.valid = true;
  fetched.mockReset();
  fetched.mockImplementation(() => Promise.resolve(new Response('[]')));
  vi.stubGlobal('fetch', fetched);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const reads: [string, () => Promise<unknown>][] = [
  ['sources', getSources],
  ['destinations', getDestinations],
  ['routes', getRoutes],
  ['stats', getStats],
  ['deliveries', () => getDeliveries(new URLSearchParams())],
  ['events', () => getEvents(new URLSearchParams())],
  ['a delivery', () => getDelivery(ID, new URLSearchParams())],
  ['an event', () => getEvent(ID)],
  ['a bad delivery ID', () => getDelivery('stats', new URLSearchParams())],
];

describe('reads', () => {
  it.each(reads)('of %s need a session, and send nothing without one', async (_name, read) => {
    session.valid = false;

    await expect(read()).rejects.toThrow('redirect:/login');
    expect(fetched).not.toHaveBeenCalled();
  });

  it.each(['stats', '../sources', `${ID}/../../sources`, '%2e%2e'])(
    'never put %j into an API path',
    async (id) => {
      const results = [await getDelivery(id, new URLSearchParams()), await getEvent(id)];

      expect(results).toEqual(Array(2).fill({ ok: false, problem: 'not-found' }));
      expect(fetched).not.toHaveBeenCalled();
    },
  );

  it('cut an event body and drop the full copy', async () => {
    const stored = Buffer.from('a'.repeat(BODY_LIMIT_BYTES + 100));
    fetched.mockImplementation(() =>
      Promise.resolve(
        Response.json({
          id: ID,
          sourceId: ID,
          providerEventId: 'evt',
          eventType: 'x',
          receivedAt: '2026-01-01T00:00:00.000Z',
          headers: {},
          rawBodyBase64: stored.toString('base64'),
          rawBodyBytes: stored.length,
          deliveries: [],
          moreDeliveries: false,
        }),
      ),
    );

    const result = await getEvent(ID);

    expect(fetched.mock.calls[0]?.[0]).toBe(`http://127.0.0.1:3000/events/${ID}`);
    if (!result.ok) throw new Error(result.problem);
    expect(result.data).not.toHaveProperty('rawBodyBase64');
    expect(result.data.body.text).toHaveLength(BODY_LIMIT_BYTES);
    expect(result.data.body.truncated).toBe(true);
  });
});
