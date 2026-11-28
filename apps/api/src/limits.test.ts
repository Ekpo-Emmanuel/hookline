/** The rate limits, the order of the ingest checks, and the quotas, over real HTTP. */
import { createHmac, randomUUID } from 'node:crypto';
import net from 'node:net';
import { events } from '@hookline/db';
import { signDashboardToken } from '@hookline/shared/dashboard-token';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ApiLimits } from './limit-rules.js';
import { hashIngestToken, newIngestToken } from './sources/ingest-token.js';
import { startTestApp } from './test-app.js';
import { addMember, createUser, createWorkspace } from './testing/seed.js';

type App = Awaited<ReturnType<typeof startTestApp>>;

/** Of the right shape, and no source's. A new one each time, so none is remembered. */
const unknownPath = () => `/i/${newIngestToken()}`;

const SECRET = 'test-signing-secret';
const MAX_BODY_BYTES = 2048;
/** So slow to refill that none comes back during a test. */
const only = (capacity: number) => ({ capacity, perSecond: 0.001 });

const started: App[] = [];

/** Each call gets its own database and its own counters. */
async function start(limits: Partial<ApiLimits> = {}, env: NodeJS.ProcessEnv = {}) {
  const app = await startTestApp({ INGEST_MAX_BODY_BYTES: String(MAX_BODY_BYTES), ...env }, limits);
  started.push(app);
  return app;
}

/** After each test, so that the apps' database connections do not pile up. */
const stopStarted = async () => {
  await Promise.all(started.splice(0).map((app) => app.stop()));
};

/** A new workspace with a key and a GitHub source. */
async function tenant(app: App) {
  const workspaceId = await createWorkspace(app.db);
  const key = await app.newApiKey(workspaceId);
  const response = await app.call(
    'POST',
    '/sources',
    { name: 's', provider: 'github', signingSecret: SECRET },
    `Bearer ${key}`,
  );
  expect(response.status, response.text).toBe(201);
  const source = response.body as { id: string; ingestUrl: string };
  return {
    workspaceId,
    key,
    sourceId: source.id,
    path: new URL(source.ingestUrl).pathname,
  };
}

async function send(app: App, path: string, headers: Record<string, string> = {}) {
  const body = '{}';
  const response = await fetch(`${app.baseUrl}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-github-event': 'push',
      'x-github-delivery': randomUUID(),
      'x-hub-signature-256': `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`,
      ...headers,
    },
    body,
  });
  await response.arrayBuffer();
  return response;
}

/**
 * Sends the headers of a request and none of its body. Only a server that answers
 * without reading the body answers this at all.
 */
function headersOnly(app: App, path: string, contentLength: number): Promise<number> {
  const { hostname, port } = new URL(app.baseUrl);
  return new Promise((resolve, reject) => {
    const socket = net.connect(Number(port), hostname, () => {
      socket.write(
        `POST ${path} HTTP/1.1\r\nHost: x\r\nContent-Length: ${String(contentLength)}\r\n\r\n`,
      );
    });
    socket.setTimeout(5000, () => {
      socket.destroy();
      reject(new Error('No answer: the server is waiting for the body'));
    });
    socket.once('data', (data) => {
      socket.destroy();
      resolve(Number(data.toString().split(' ')[1]));
    });
    socket.on('error', reject);
  });
}

const eventCount = async (app: App, sourceId: string) =>
  (await app.db.select().from(events).where(eq(events.sourceId, sourceId))).length;

describe('before the body is read', () => {
  let app: App;
  let source: Awaited<ReturnType<typeof tenant>>;
  beforeAll(async () => {
    app = await start({ unknownIngestToken: only(2), ingest: only(1) });
    source = await tenant(app);
  });
  afterAll(stopStarted);

  // In this order: each step uses up what the next one needs.
  it('refuses a declared length over the limit, and counts nothing for it', async () => {
    for (let i = 0; i < 5; i++) {
      expect(await headersOnly(app, unknownPath(), MAX_BODY_BYTES + 1)).toBe(413);
    }
  });

  it('answers unknown tokens, then limits their address', async () => {
    expect(await headersOnly(app, unknownPath(), 100)).toBe(404);
    expect(await headersOnly(app, '/i/not-a-token', 100)).toBe(404);
    expect(await headersOnly(app, unknownPath(), 100)).toBe(429);
    expect(await headersOnly(app, '/i/not-a-token', 100)).toBe(429);
  });

  it('never holds back a real token from that address, within its workspace limit', async () => {
    expect((await send(app, source.path)).status).toBe(200);

    expect(await headersOnly(app, source.path, 100)).toBe(429);
    // Another workspace, same address: its token still works.
    expect((await send(app, (await tenant(app)).path)).status).toBe(200);
  });
});

describe('what causes a token lookup', () => {
  let app: App;
  beforeAll(async () => {
    app = await start();
  });
  afterAll(stopStarted);

  /** Gives a source this token, behind the API's back. A later lookup would find it. */
  async function plant(token: string) {
    const { sourceId } = await tenant(app);
    await app.db.execute(
      sql`UPDATE sources SET ingest_token_hash = ${hashIngestToken(token)} WHERE id = ${sourceId}`,
    );
  }

  it('is not a repeat of an unknown token', async () => {
    const token = newIngestToken();
    expect((await send(app, `/i/${token}`)).status).toBe(404);
    await plant(token);

    expect((await send(app, `/i/${token}`)).status).toBe(404);
  });

  it('is the first use of a token', async () => {
    const token = newIngestToken();
    await plant(token);

    expect((await send(app, `/i/${token}`)).status).toBe(200);
  });

  it.each(['short', 'a'.repeat(44), `${'a'.repeat(42)}.`])(
    'is not the shapeless %s',
    async (token) => {
      await plant(token);

      expect((await send(app, `/i/${token}`)).status).toBe(404);
    },
  );
});

describe('ingest limits', () => {
  afterEach(stopStarted);

  it('limits each workspace apart, says when to retry, and stores nothing refused', async () => {
    const app = await start({ ingest: only(2) });
    const noisy = await tenant(app);
    const quiet = await tenant(app);

    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push(await send(app, noisy.path));

    expect(statuses.map((response) => response.status)).toEqual([200, 200, 429]);
    expect(Number(statuses[2]?.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await eventCount(app, noisy.sourceId)).toBe(2);
    expect((await send(app, quiet.path)).status).toBe(200);
  });

  it('does not count requests of real sources against their address', async () => {
    const app = await start({ unknownIngestToken: only(1) });
    const source = await tenant(app);

    for (let i = 0; i < 5; i++) expect((await send(app, source.path)).status).toBe(200);

    expect((await send(app, unknownPath())).status).toBe(404);
    expect((await send(app, unknownPath())).status).toBe(429);
  });

  it('ignores X-Forwarded-For unless a proxy is trusted', async () => {
    const app = await start({ unknownIngestToken: only(1) });
    const from = (address: string) => send(app, unknownPath(), { 'x-forwarded-for': address });

    expect((await from('203.0.113.1')).status).toBe(404);
    expect((await from('203.0.113.2')).status).toBe(429);
  });

  it('counts the address that a trusted proxy reports, and no earlier one', async () => {
    const app = await start({ unknownIngestToken: only(1) }, { TRUSTED_PROXY_HOPS: '1' });
    // The last entry is the proxy's. A client can write anything before it.
    const from = (chain: string) => send(app, unknownPath(), { 'x-forwarded-for': chain });

    expect((await from('203.0.113.1')).status).toBe(404);
    expect((await from('203.0.113.2')).status).toBe(404);
    expect((await from('198.51.100.9, 203.0.113.1')).status).toBe(429);
  });

  it('still limits, and still accepts, while Redis cannot be reached', async () => {
    const app = await start({ ingest: only(2) }, { REDIS_URL: 'redis://127.0.0.1:1' });
    const source = await tenant(app);

    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push((await send(app, source.path)).status);

    expect(statuses).toEqual([200, 200, 429]);
  });
});

describe('management limits', () => {
  afterEach(stopStarted);

  const sources = (app: App, authorization: string) =>
    app.call('GET', '/sources', undefined, authorization);

  async function member(app: App, workspaceId: string) {
    const userId = await createUser(app.db);
    await addMember(app.db, workspaceId, userId);
    return async () =>
      `Bearer ${await signDashboardToken(app.dashboardPrivateKey, {
        purpose: 'management',
        userId,
        workspaceId,
      })}`;
  }

  it('limits refused keys by address, and never an accepted one', async () => {
    const app = await start({ failedApiKey: only(2) });
    const mine = await tenant(app);
    const userToken = await member(app, mine.workspaceId);
    // Accepted keys count nothing.
    for (let i = 0; i < 5; i++) expect((await sources(app, `Bearer ${mine.key}`)).status).toBe(200);

    const wrong = () => sources(app, `Bearer hlk_${randomUUID()}`);
    expect([(await wrong()).status, (await wrong()).status]).toEqual([401, 401]);

    expect((await wrong()).status).toBe(429);
    // From the same address, a good key still works.
    expect((await sources(app, `Bearer ${mine.key}`)).status).toBe(200);
    // So does a signed-in user.
    expect((await sources(app, await userToken())).status).toBe(200);
  });

  it("limits a workspace's keys, apart from other workspaces and from its users", async () => {
    // The source's creation is the first of the noisy workspace's three.
    const app = await start({ apiKeyRequests: only(3), userRequests: only(2) });
    const noisy = await tenant(app);
    const quiet = await tenant(app);
    const userToken = await member(app, noisy.workspaceId);

    const statuses = [];
    for (let i = 0; i < 3; i++) {
      statuses.push((await sources(app, `Bearer ${noisy.key}`)).status);
    }

    expect(statuses).toEqual([200, 200, 429]);
    expect((await sources(app, `Bearer ${quiet.key}`)).status).toBe(200);
    // The owner can still act, for example to revoke the key that floods.
    expect((await sources(app, await userToken())).status).toBe(200);
    expect((await sources(app, await userToken())).status).toBe(200);
    expect((await sources(app, await userToken())).status).toBe(429);
  });
});

describe('quotas', () => {
  let app: App;
  beforeAll(async () => {
    app = await start();
  });
  afterAll(stopStarted);

  const creations = {
    sources: () => ({ name: 's', provider: 'github' }),
    destinations: () => ({ name: 'd', url: 'https://example.com/hook' }),
  };

  it.each(['sources', 'destinations'] as const)(
    'allows 20 %s per workspace, also when the last ones are asked for together',
    async (kind) => {
      const key = await app.newApiKey(await createWorkspace(app.db));
      const create = () => app.call('POST', `/${kind}`, creations[kind](), `Bearer ${key}`);
      for (let i = 0; i < 18; i++) expect((await create()).status).toBe(201);

      const together = await Promise.all(Array.from({ length: 8 }, create));

      expect(together.filter((response) => response.status === 201)).toHaveLength(2);
      const refused = together.find((response) => response.status !== 201);
      expect(refused?.status).toBe(409);
      expect(refused?.text).toContain(`already has 20 ${kind}`);
      const list = await app.call('GET', `/${kind}`, undefined, `Bearer ${key}`);
      expect(list.body).toHaveLength(20);
      // Another workspace has its own room.
      expect((await app.call('POST', `/${kind}`, creations[kind]())).status).toBe(201);
    },
  );

  it('allows 10 keys that are not revoked', async () => {
    const workspaceId = await createWorkspace(app.db);
    const userId = await createUser(app.db);
    await addMember(app.db, workspaceId, userId);
    const asUser = async (path: string, body?: unknown) =>
      app.call(
        'POST',
        path,
        body,
        `Bearer ${await signDashboardToken(app.dashboardPrivateKey, {
          purpose: 'management',
          userId,
          workspaceId,
        })}`,
      );
    const create = () => asUser('/api-keys', { name: 'k' });
    for (let i = 0; i < 8; i++) expect((await create()).status).toBe(201);

    const together = await Promise.all(Array.from({ length: 6 }, create));

    expect(together.filter((response) => response.status === 201)).toHaveLength(2);
    expect(together.find((response) => response.status !== 201)?.status).toBe(409);
    // The local command is held to it too.
    await expect(app.newApiKey(workspaceId)).rejects.toThrow('10 active API keys');

    const { rows } = await app.db.execute<{ id: string }>(
      sql`SELECT id FROM api_keys WHERE workspace_id = ${workspaceId} LIMIT 1`,
    );
    expect((await asUser(`/api-keys/${rows[0]?.id ?? ''}/revoke`)).status).toBe(200);
    expect((await create()).status).toBe(201);
  });
});
