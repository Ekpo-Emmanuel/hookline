/**
 * Every management route, tried from one workspace against another's rows, and with
 * every kind of credential. The table below must name every route that the application
 * registers, so a new route fails this test until someone has said how it is isolated.
 */
import { randomUUID } from 'node:crypto';
import { insertApiKey } from '@hookline/db';
import { signDashboardToken } from '@hookline/shared/dashboard-token';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApp } from './test-app.js';
import {
  addMember,
  createDelivery,
  createDestination,
  createEvent,
  createSource,
  createUser,
  createWorkspace,
} from './testing/seed.js';

type App = Awaited<ReturnType<typeof startTestApp>>;
type Client = App['call'];

/** One workspace's rows, with the IDs that an attacker would need. */
interface Rows {
  workspaceId: string;
  sourceId: string;
  destinationId: string;
  routeId: string;
  eventId: string;
  deadId: string;
  pendingId: string;
  apiKeyId: string;
  apiKeyPrefix: string;
}

let app: App;
let attacker: Client;
/** The two ways to act in my workspace, each attacked with in turn. */
let byApiKey: Client;
let byMemberToken: Client;
let attackingWithKey = true;
let myKey: string;
const keys = new Map<string, string>();
let myUserId: string;
let mine: Rows;
let theirs: Rows;

async function seed(workspaceId: string): Promise<Rows> {
  const sourceId = await createSource(app.db, workspaceId);
  const destinationId = await createDestination(app.db, workspaceId);
  const { rows } = await app.db.execute<{ id: string }>(
    sql`INSERT INTO routes (workspace_id, source_id, destination_id)
        VALUES (${workspaceId}, ${sourceId}, ${destinationId}) RETURNING id`,
  );
  const eventId = await createEvent(app.db, { sourceId });
  const deadId = await createDelivery(app.db, {
    sourceId,
    destinationId,
    eventId,
    status: 'dead',
  });
  const pendingId = await createDelivery(app.db, { sourceId, destinationId });
  const { key, row } = await insertApiKey(app.db, { workspaceId, name: 'k', createdBy: null });
  keys.set(workspaceId, key);
  return {
    apiKeyId: row.id,
    apiKeyPrefix: row.displayPrefix,
    workspaceId,
    sourceId,
    destinationId,
    routeId: rows[0]?.id ?? '',
    eventId,
    deadId,
    pendingId,
  };
}

/** Everything that a workspace owns, to show that nothing in it changed. */
async function snapshot({ workspaceId }: Rows): Promise<string> {
  const tables = [
    sql`SELECT * FROM sources WHERE workspace_id = ${workspaceId} ORDER BY id`,
    sql`SELECT * FROM destinations WHERE workspace_id = ${workspaceId} ORDER BY id`,
    sql`SELECT c.* FROM destination_circuits c JOIN destinations d ON d.id = c.destination_id
        WHERE d.workspace_id = ${workspaceId} ORDER BY c.destination_id`,
    sql`SELECT * FROM routes WHERE workspace_id = ${workspaceId} ORDER BY id`,
    sql`SELECT * FROM events WHERE workspace_id = ${workspaceId} ORDER BY id`,
    sql`SELECT * FROM deliveries WHERE workspace_id = ${workspaceId} ORDER BY id`,
    sql`SELECT * FROM api_keys WHERE workspace_id = ${workspaceId} ORDER BY id`,
  ];
  const results = [];
  for (const query of tables) results.push((await app.db.execute(query)).rows);
  return JSON.stringify(results);
}

beforeAll(async () => {
  app = await startTestApp();
  mine = await seed(await createWorkspace(app.db));
  theirs = await seed(await createWorkspace(app.db));
  myKey = keys.get(mine.workspaceId) ?? '';
  myUserId = await createUser(app.db);
  await addMember(app.db, mine.workspaceId, myUserId);
  // The test app's own key is of the default workspace, so only these credentials can
  // put a request in my workspace. The token is signed anew each time.
  byApiKey = (method, path, body, authorization) =>
    app.call(method, path, body, authorization === undefined ? `Bearer ${myKey}` : authorization);
  byMemberToken = async (method, path, body, authorization) =>
    app.call(
      method,
      path,
      body,
      authorization === undefined ? await memberToken(mine.workspaceId) : authorization,
    );
  attacker = byApiKey;
});

const memberToken = async (workspaceId: string) =>
  `Bearer ${await signDashboardToken(app.dashboardPrivateKey, {
    purpose: 'management',
    userId: myUserId,
    workspaceId,
  })}`;

afterAll(async () => {
  await app.stop();
});

/** No ID of the other workspace may appear anywhere in an answer. */
function expectNothingOfTheirs(text: string) {
  const { workspaceId: _workspace, ...ids } = theirs;
  for (const [name, id] of Object.entries({ ...ids, theirWorkspace: theirs.workspaceId })) {
    expect(text, `the answer holds their ${name}`).not.toContain(id);
  }
}

async function refused(method: string, path: string, body?: unknown) {
  const response = await attacker(method, path, body);
  expect(response.status, `${method} ${path}: ${response.text}`).toBe(404);
  expectNothingOfTheirs(response.text);
}

/** A list or a count: answered, with nothing of theirs in it. */
async function answered(path: string) {
  const response = await attacker('GET', path);
  expect(response.status, `${path}: ${response.text}`).toBe(200);
  expectNothingOfTheirs(response.text);
  return response.body;
}

/** The list holds my row, so an empty answer cannot pass for isolation. */
async function listsOnlyMine(path: string, myId: string) {
  const body = await answered(path);
  expect(JSON.stringify(body)).toContain(myId);
}

const items = async (path: string) => ((await answered(path)) as { items: unknown[] }).items;

/** Keyed as Express names routes. Each entry tries to reach the other workspace. */
const ATTACKS: Record<string, () => Promise<void>> = {
  'GET /api-keys': () => listsOnlyMine('/api-keys', mine.apiKeyId),
  'POST /api-keys': async () => {
    const response = await attacker('POST', '/api-keys', {
      name: 'planted',
      workspaceId: theirs.workspaceId,
    });
    // A key may not make keys at all. A user may, but cannot choose the workspace.
    expect(response.status, response.text).toBe(attackingWithKey ? 403 : 400);
  },
  'POST /api-keys/:id/revoke': async () => {
    const response = await attacker('POST', `/api-keys/${theirs.apiKeyId}/revoke`);
    expect(response.status, response.text).toBe(attackingWithKey ? 403 : 404);
    expectNothingOfTheirs(response.text);
  },

  'GET /sources': () => listsOnlyMine('/sources', mine.sourceId),
  'POST /sources': async () => {
    // The body cannot choose a workspace.
    const response = await attacker('POST', '/sources', {
      name: 'planted',
      provider: 'github',
      workspaceId: theirs.workspaceId,
    });
    expect(response.status).toBe(400);
  },
  'PUT /sources/:id/signing-secret': () =>
    refused('PUT', `/sources/${theirs.sourceId}/signing-secret`, { signingSecret: 'taken' }),

  'GET /destinations': () => listsOnlyMine('/destinations', mine.destinationId),
  'POST /destinations': async () => {
    const response = await attacker('POST', '/destinations', {
      name: 'planted',
      url: 'https://example.com/hook',
      workspaceId: theirs.workspaceId,
    });
    expect(response.status).toBe(400);
  },
  'POST /destinations/:id/pause': () =>
    refused('POST', `/destinations/${theirs.destinationId}/pause`),
  'POST /destinations/:id/resume': () =>
    refused('POST', `/destinations/${theirs.destinationId}/resume`),

  'GET /routes': () => listsOnlyMine('/routes', mine.routeId),
  'POST /routes': async () => {
    // Theirs on either side, or on both.
    for (const [sourceId, destinationId] of [
      [theirs.sourceId, mine.destinationId],
      [mine.sourceId, theirs.destinationId],
      [theirs.sourceId, theirs.destinationId],
    ]) {
      const response = await attacker('POST', '/routes', { sourceId, destinationId });
      expect(response.status, response.text).toBe(404);
    }
  },
  'DELETE /routes/:id': () => refused('DELETE', `/routes/${theirs.routeId}`),

  'GET /events': async () => {
    await listsOnlyMine('/events', mine.eventId);
    expect(await items(`/events?sourceId=${theirs.sourceId}`)).toEqual([]);
    // A cursor is only a position. It does not widen what can be seen.
    const cursor = Buffer.from(
      JSON.stringify({ o: 'events', t: '2999-01-01T00:00:00.000000Z', id: theirs.eventId }),
    ).toString('base64url');
    expect(await items(`/events?sourceId=${theirs.sourceId}&cursor=${cursor}`)).toEqual([]);
  },
  'GET /events/:id': () => refused('GET', `/events/${theirs.eventId}`),

  'GET /deliveries': async () => {
    await listsOnlyMine('/deliveries', mine.deadId);
    await listsOnlyMine('/deliveries?status=dead&sort=died', mine.deadId);
    for (const filter of [
      `destinationId=${theirs.destinationId}`,
      `sourceId=${theirs.sourceId}`,
      `status=dead&destinationId=${theirs.destinationId}`,
    ]) {
      expect(await items(`/deliveries?${filter}`)).toEqual([]);
    }
  },
  'GET /deliveries/stats': async () => {
    const counts = async (path: string) => ((await answered(path)) as { counts: unknown }).counts;
    // Mine only: one dead and one pending, not theirs as well.
    expect(await counts('/deliveries/stats')).toEqual({ pending: 1, delivered: 0, dead: 1 });
    expect(await counts(`/deliveries/stats?destinationId=${theirs.destinationId}`)).toEqual({
      pending: 0,
      delivered: 0,
      dead: 0,
    });
  },
  'GET /deliveries/:id': async () => {
    await refused('GET', `/deliveries/${theirs.deadId}`);
    await refused('GET', `/deliveries/${theirs.pendingId}`);
  },
  'POST /deliveries/:id/replay': async () => {
    await refused('POST', `/deliveries/${theirs.deadId}/replay`);
    await refused('POST', `/deliveries/${theirs.deadId}/replay`, { expectedAttemptCount: 0 });
    // Not 409, which would tell that their delivery exists and is not dead.
    await refused('POST', `/deliveries/${theirs.pendingId}/replay`);
  },
  'POST /deliveries/replay': async () => {
    for (const filter of [{ destinationId: theirs.destinationId }, { sourceId: theirs.sourceId }]) {
      const preview = await attacker('POST', '/deliveries/replay', { filter, dryRun: true });
      expect(preview.body).toMatchObject({ matched: 0 });
      const replay = await attacker('POST', '/deliveries/replay', { filter });
      expect(replay.body).toMatchObject({ replayed: 0, hasMore: false });
    }
    // A filter that both workspaces match counts and replays only mine.
    const filter = { eventType: 'invoice.paid' };
    const preview = await attacker('POST', '/deliveries/replay', { filter, dryRun: true });
    expect(preview.body).toMatchObject({ matched: 1 });
    const replay = await attacker('POST', '/deliveries/replay', { filter });
    expect(replay.body).toMatchObject({ replayed: 1, hasMore: false });
  },
};

/** An API key gets 403 here: only a signed-in user may. */
const USERS_ONLY = ['POST /api-keys', 'POST /api-keys/:id/revoke'];

/** Takes a user, not a workspace, and has tests of its own: workspaces.test.ts. */
const NOT_SCOPED = ['POST /dashboard/workspace'];

/** Authenticated by the provider's signature and the source's token, nothing else. */
const NOT_MANAGEMENT = ['POST /i/:token'];

interface Layer {
  route?: { path: string; methods: Record<string, boolean> };
}

/** The routes that Express holds, as the running application registered them. */
function registeredRoutes(): string[] {
  const express = app.app.getHttpAdapter().getInstance() as { router: { stack: Layer[] } };
  return express.router.stack.flatMap(({ route }) =>
    route
      ? Object.keys(route.methods).map((method) => `${method.toUpperCase()} ${route.path}`)
      : [],
  );
}

describe('tenant isolation', () => {
  it('has an entry for every route of the application, and no stale one', () => {
    const routes = registeredRoutes();

    expect(routes.length).toBeGreaterThan(10);
    expect([...Object.keys(ATTACKS), ...NOT_SCOPED, ...NOT_MANAGEMENT].sort()).toEqual(
      [...routes].sort(),
    );
  });

  describe.each(['an API key', "a member's token"])('with %s', (credential) => {
    beforeAll(async () => {
      attackingWithKey = credential === 'an API key';
      attacker = attackingWithKey ? byApiKey : byMemberToken;
      // The earlier round replayed my dead delivery.
      await app.db.execute(
        sql`UPDATE deliveries SET status = 'dead', next_attempt_at = NULL, dead_at = now(),
            dead_reason = 'attempts_exhausted' WHERE id = ${mine.deadId}`,
      );
    });

    it.each(Object.keys(ATTACKS))('%s cannot reach another workspace', async (route) => {
      const before = await snapshot(theirs);

      await ATTACKS[route]?.();

      expect(await snapshot(theirs), 'their rows changed').toBe(before);
    });
  });

  it('would notice a change: the same actions work on rows of my own', async () => {
    const before = await snapshot(theirs);

    const paused = await app.call(
      'POST',
      `/destinations/${theirs.destinationId}/pause`,
      undefined,
      `Bearer ${keys.get(theirs.workspaceId) ?? ''}`,
    );

    expect(paused.status).toBe(200);
    expect(await snapshot(theirs)).not.toBe(before);
  });

  describe.each(Object.keys(CREDENTIALS))('each route with %s', (credential) => {
    it.each([...Object.keys(ATTACKS), ...NOT_SCOPED])('%s', async (route) => {
      const [method = '', template = ''] = route.split(' ');
      const expected = expectedStatus(route, credential);
      // A refused credential aims at their row. An accepted one gets an ID that is
      // nobody's, and no body, so that it changes nothing.
      const id = expected === 'accepted' ? randomUUID() : theirs.destinationId;
      const authorization = await CREDENTIALS[credential]?.();
      const before = await snapshot(theirs);

      const response = await app.call(
        method,
        template.replace(':id', id),
        undefined,
        authorization ?? null,
      );

      if (expected === 'accepted') {
        expect([200, 400, 404], response.text).toContain(response.status);
      } else {
        expect(response.status, response.text).toBe(expected);
      }
      expectNothingOfTheirs(response.text);
      expect(await snapshot(theirs)).toBe(before);
    });
  });
});

/** Every kind of credential that can arrive, as the Authorization header. */
const CREDENTIALS: Record<string, () => Promise<string | null>> = {
  'an API key': () => Promise.resolve(`Bearer ${myKey}`),
  "a member's token": () => memberToken(mine.workspaceId),
  'a revoked API key': async () => {
    const { key, row } = await insertApiKey(app.db, {
      workspaceId: mine.workspaceId,
      name: 'revoked',
      createdBy: myUserId,
    });
    await app.db.execute(sql`UPDATE api_keys SET revoked_at = now() WHERE id = ${row.id}`);
    return `Bearer ${key}`;
  },
  'an unknown API key': () => Promise.resolve(`Bearer hlk_${'x'.repeat(43)}`),
  'a token for a workspace not mine': () => memberToken(theirs.workspaceId),
  'an onboarding token': async () =>
    `Bearer ${await signDashboardToken(app.dashboardPrivateKey, {
      purpose: 'onboarding',
      userId: myUserId,
    })}`,
  'no credential': () => Promise.resolve(null),
};

function expectedStatus(route: string, credential: string): 'accepted' | 401 | 403 {
  if (NOT_SCOPED.includes(route)) {
    return credential === 'an onboarding token' ? 'accepted' : 401;
  }
  if (credential === "a member's token") return 'accepted';
  if (credential === 'an API key') return USERS_ONLY.includes(route) ? 403 : 'accepted';
  return 401;
}
