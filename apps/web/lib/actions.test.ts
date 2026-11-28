/**
 * What the actions send, and what they refuse to send. The browser tests run them
 * against a real API.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import nextConfig from '../next.config';
import type { ReplayFilter } from './action-input';
import * as actions from './actions';
import { bulkReplayFilter, parseDeliveryQuery } from './query';

const session = { valid: true };
const refresh = vi.fn();

vi.mock('server-only', () => ({}));
vi.mock('./api-access', () => ({
  apiAccess: () =>
    Promise.resolve({ ok: true, config: { baseUrl: 'http://127.0.0.1:3000', token: 't' } }),
}));
vi.mock('next/cache', () => ({
  refresh: () => {
    refresh();
  },
}));
vi.mock('./auth', () => ({
  requireSession: () =>
    session.valid ? Promise.resolve() : Promise.reject(new Error('redirect:/login')),
}));

const ID = '0199b0a0-1111-7222-8333-944455556666';
const CUTOFF = '2026-01-01T10:00:00.123456Z';
const SECRET = 'whsec_not-a-real-secret';

const fetched = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const log = vi.fn();

const respond = (status: number, body?: unknown) => {
  fetched.mockImplementation(() =>
    Promise.resolve(
      body === undefined ? new Response(null, { status }) : Response.json(body, { status }),
    ),
  );
};

const sent = () => {
  const [url, init] = fetched.mock.calls[0] ?? [];
  return {
    url,
    method: init?.method,
    body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
    redirect: init?.redirect,
  };
};

beforeEach(() => {
  session.valid = true;
  refresh.mockReset();
  log.mockReset();
  fetched.mockReset();
  respond(500, {});
  vi.stubGlobal('fetch', fetched);
  vi.spyOn(console, 'error').mockImplementation(log);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** One call of each action, with arguments that would be accepted. */
const CALLS: Record<keyof typeof actions, () => Promise<unknown>> = {
  replayDelivery: () => actions.replayDelivery(ID, 3),
  previewReplay: () => actions.previewReplay({ destinationId: ID }),
  replayMatching: () => actions.replayMatching({ destinationId: ID }, CUTOFF),
  pauseDestination: () => actions.pauseDestination(ID),
  resumeDestination: () => actions.resumeDestination(ID),
  createRoute: () => actions.createRoute({ sourceId: ID, destinationId: ID }),
  deleteRoute: () => actions.deleteRoute(ID),
  createSource: () => actions.createSource({ name: 'n', provider: 'github' }),
  createDestination: () => actions.createDestination({ name: 'n', url: 'https://example.com' }),
  setSigningSecret: () => actions.setSigningSecret(ID, SECRET),
  createApiKey: () => actions.createApiKey({ name: 'n' }),
  revokeApiKey: () => actions.revokeApiKey(ID),
};

describe('every action', () => {
  it('is listed here', () => {
    expect(Object.keys(actions).sort()).toEqual(Object.keys(CALLS).sort());
  });

  it.each(Object.entries(CALLS))('%s needs a session', async (_name, call) => {
    session.valid = false;

    await expect(call()).rejects.toThrow('redirect:/login');
    expect(fetched).not.toHaveBeenCalled();
  });

  it.each(Object.entries(CALLS))('%s reaches the API with one', async (_name, call) => {
    await call();

    expect(fetched).toHaveBeenCalledTimes(1);
    expect(sent().redirect).toBe('error');
  });
});

describe('arguments posted straight to an action', () => {
  const bad = ['../sources', `${ID}/replay`, 'stats', '', null, 7, { toString: () => ID }];

  it.each(bad)('never put %j into an API path', async (value) => {
    const id = value as string;
    const results = [
      await actions.replayDelivery(id, 0),
      await actions.pauseDestination(id),
      await actions.resumeDestination(id),
      await actions.deleteRoute(id),
      await actions.setSigningSecret(id, SECRET),
      await actions.revokeApiKey(id),
    ];

    expect(results).toEqual(Array(6).fill({ ok: false, error: 'These values are not valid.' }));
    expect(fetched).not.toHaveBeenCalled();
  });

  it.each<[string, unknown]>([
    ['no condition', {}],
    ['only empty conditions', { destinationId: undefined }],
    ['an unknown condition', { destinationId: ID, status: 'delivered' }],
    ['a misspelled one', { destinationID: ID }],
    ['a bad ID', { destinationId: 'x' }],
    ['a bad time', { from: 'yesterday' }],
  ])('cannot bulk replay with %s', async (_name, input) => {
    // As a caller that does not use the dashboard's types would post it.
    const filter = input as ReplayFilter;

    expect(await actions.previewReplay(filter)).toMatchObject({ ok: false });
    expect(await actions.replayMatching(filter, CUTOFF)).toMatchObject({ ok: false });
    expect(fetched).not.toHaveBeenCalled();
  });

  it.each<unknown>([undefined, '', '2026-01-01', 'now', '2026-01-01T10:00:00Z'])(
    'cannot bulk replay without the cutoff of a preview: %j',
    async (cutoff) => {
      const result = await actions.replayMatching({ destinationId: ID }, cutoff as string);

      expect(result).toMatchObject({ ok: false });
      expect(fetched).not.toHaveBeenCalled();
    },
  );

  it('cannot replay without an expected attempt count', async () => {
    for (const count of [undefined, -1, 1.5, '3']) {
      await actions.replayDelivery(ID, count as number);
    }

    expect(fetched).not.toHaveBeenCalled();
  });
});

describe('what is sent and returned', () => {
  it('sends the attempt count that the page showed', async () => {
    await actions.replayDelivery(ID, 3);

    expect(sent()).toMatchObject({
      url: `http://127.0.0.1:3000/deliveries/${ID}/replay`,
      method: 'POST',
      body: { expectedAttemptCount: 3 },
    });
  });

  it('previews with a dry run, which does not refresh the page', async () => {
    respond(200, { dryRun: true, deadBefore: CUTOFF, matched: 4 });

    expect(await actions.previewReplay({ destinationId: ID })).toEqual({
      ok: true,
      data: { matched: 4, deadBefore: CUTOFF },
    });
    expect(sent().body).toEqual({ filter: { destinationId: ID }, dryRun: true });
    expect(refresh).not.toHaveBeenCalled();
  });

  it('replays with the previewed cutoff and at most 1,000', async () => {
    respond(200, { dryRun: false, deadBefore: CUTOFF, replayed: 1000, hasMore: true });

    expect(await actions.replayMatching({ eventType: 'push' }, CUTOFF)).toEqual({
      ok: true,
      data: { replayed: 1000, hasMore: true },
    });
    expect(sent().body).toEqual({
      filter: { eventType: 'push' },
      deadBefore: CUTOFF,
      limit: 1000,
    });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('returns only the name and the ingest URL of a new source', async () => {
    respond(201, {
      id: ID,
      name: 'n',
      provider: 'github',
      hasSigningSecret: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      ingestUrl: 'https://hooks.example.test/i/token',
    });

    expect(await actions.createSource({ name: 'n', provider: 'github' })).toEqual({
      ok: true,
      data: { name: 'n', ingestUrl: 'https://hooks.example.test/i/token' },
    });
  });

  it('returns only the name and the key of a new API key', async () => {
    const key = `hlk_${'a'.repeat(43)}`;
    respond(201, {
      id: ID,
      name: 'n',
      displayPrefix: key.slice(0, 12),
      createdByName: 'u',
      createdAt: '2026-01-01T00:00:00.000Z',
      lastUsedAt: null,
      revokedAt: null,
      key,
    });

    expect(await actions.createApiKey({ name: 'n' })).toEqual({
      ok: true,
      data: { name: 'n', key },
    });
  });

  it('accepts an answer without a body', async () => {
    respond(204);

    expect(await actions.deleteRoute(ID)).toEqual({ ok: true, data: null });
    expect(sent().method).toBe('DELETE');
  });

  it('passes on why the API refused, without refreshing', async () => {
    respond(400, { message: ['url: must use https'] });

    expect(await actions.createDestination({ name: 'n', url: 'http://example.com' })).toEqual({
      ok: false,
      error: 'The API refused this: url: must use https.',
    });
    expect(refresh).not.toHaveBeenCalled();
  });

  it('says that nothing changed when the API refused for too many requests', async () => {
    respond(429, { statusCode: 429, message: 'Too many requests' });

    const result = await actions.createRoute({ sourceId: ID, destinationId: ID });

    expect(JSON.stringify(result)).toContain('Nothing was changed');
  });

  it('says when the state has changed, and shows the new state', async () => {
    respond(409, { message: 'This route already exists' });

    const result = await actions.createRoute({ sourceId: ID, destinationId: ID });

    expect(result).toMatchObject({ ok: false });
    expect(JSON.stringify(result)).toContain('already exists');
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['no answer', () => Promise.reject(new TypeError('network'))],
    ['a failure', () => Promise.resolve(Response.json({}, { status: 500 }))],
    ['an unreadable success', () => Promise.resolve(Response.json({ odd: true }))],
  ])('does not claim either way after %s', async (_name, answer) => {
    fetched.mockImplementation(answer);

    const result = await actions.createSource({ name: 'n', provider: 'github' });

    expect(JSON.stringify(result)).toContain('may or may not have happened');
  });

  it('logs no secret, whatever happens to the request', async () => {
    for (const status of [400, 409, 500]) {
      respond(status, { message: `echo ${SECRET}` });
      await actions.setSigningSecret(ID, SECRET);
    }
    fetched.mockImplementation(() => Promise.reject(new Error(SECRET)));
    await actions.createSource({ name: 'n', provider: 'stripe', signingSecret: SECRET });

    expect(log).toHaveBeenCalledTimes(4);
    expect(JSON.stringify(log.mock.calls)).not.toContain(SECRET);
  });

  it('is not printed by next dev with its arguments', () => {
    expect(nextConfig.logging).toEqual({ serverFunctions: false });
  });
});

describe('the bulk replay filter of the dead-letter queue', () => {
  const filter = (params: Record<string, string>) => bulkReplayFilter(parseDeliveryQuery(params));

  it('has every condition that the list has', () => {
    expect(
      filter({
        status: 'dead',
        sourceId: ID,
        destinationId: ID,
        eventType: 'push',
        from: '2026-01-01T10:00',
        to: '2026-01-02T10:00',
        cursor: 'abc',
      }),
    ).toEqual({
      sourceId: ID,
      destinationId: ID,
      eventType: 'push',
      from: '2026-01-01T10:00:00.000Z',
      to: '2026-01-02T10:00:00.000Z',
    });
  });

  it('needs a condition besides the status', () => {
    expect(filter({ status: 'dead' })).toBeUndefined();
    expect(filter({ status: 'dead', cursor: 'abc', sourceId: '' })).toBeUndefined();
  });

  it('is not offered when one condition is unusable, which would widen the replay', () => {
    expect(filter({ status: 'dead', destinationId: ID, from: 'yesterday' })).toBeUndefined();
  });

  it('is only for the dead-letter queue', () => {
    expect(filter({ destinationId: ID })).toBeUndefined();
    expect(filter({ status: 'pending', destinationId: ID })).toBeUndefined();
  });
});
