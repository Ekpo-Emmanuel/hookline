import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { DEFAULT_WORKSPACE_ID } from '@hookline/db';
import { signDashboardToken } from '@hookline/shared/dashboard-token';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestApp } from '../test-app.js';
import { addMember, createUser, createWorkspace } from '../testing/seed.js';

const KEY = /^hlk_[A-Za-z0-9_-]{43}$/;

let app: Awaited<ReturnType<typeof startTestApp>>;
let userId: string;
let workspaceId: string;

beforeAll(async () => {
  app = await startTestApp();
  workspaceId = await createWorkspace(app.db);
  userId = await createUser(app.db);
  await addMember(app.db, workspaceId, userId);
});

afterAll(async () => {
  await app.stop();
});

beforeEach(async () => {
  await app.db.execute(sql`DELETE FROM api_keys WHERE workspace_id = ${workspaceId}`);
});

const token = async () =>
  `Bearer ${await signDashboardToken(app.dashboardPrivateKey, {
    purpose: 'management',
    userId,
    workspaceId,
  })}`;

const asUser = async (method: string, path: string, body?: unknown) =>
  app.call(method, path, body, await token());

const withKey = (key: string, method: string, path: string, body?: unknown) =>
  app.call(method, path, body, `Bearer ${key}`);

interface Created {
  id: string;
  key: string;
  displayPrefix: string;
  createdByName: string | null;
}

async function create(name = 'script'): Promise<Created> {
  const response = await asUser('POST', '/api-keys', { name });
  expect(response.status, response.text).toBe(201);
  return response.body as Created;
}

const stored = async (id: string) => {
  const { rows } = await app.db.execute(sql`SELECT * FROM api_keys WHERE id = ${id}`);
  return rows[0] ?? {};
};

const count = async () =>
  (await app.db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM api_keys`)).rows[0]?.n;

describe('creating and listing keys', () => {
  it('returns the key once, and stores only its hash and first 12 characters', async () => {
    const created = await create();

    expect(created.key).toMatch(KEY);
    expect(created.displayPrefix).toBe(created.key.slice(0, 12));
    expect(created.createdByName).toBe('u');
    const row = await stored(created.id);
    expect(row).toMatchObject({
      workspace_id: workspaceId,
      created_by: userId,
      display_prefix: created.key.slice(0, 12),
      key_hash: createHash('sha256').update(created.key).digest('hex'),
    });
    expect(JSON.stringify(row)).not.toContain(created.key);
  });

  it('never lists the key or its hash', async () => {
    const created = await create();

    const list = await asUser('GET', '/api-keys');

    expect(list.text).toContain(created.id);
    expect(list.text).not.toContain(created.key);
    expect(list.text).not.toContain(createHash('sha256').update(created.key).digest('hex'));
  });

  it.each([{}, { name: '' }, { name: '   ' }, { name: 'x'.repeat(201) }])(
    'refuses %j',
    async (body) => {
      expect((await asUser('POST', '/api-keys', body)).status).toBe(400);
    },
  );
});

describe('using a key', () => {
  it('acts in its own workspace, whatever a header says', async () => {
    const created = await create();
    const source = await withKey(created.key, 'POST', '/sources', {
      name: 'from a script',
      provider: 'github',
    });
    expect(source.status, source.text).toBe(201);

    const response = await fetch(`${app.baseUrl}/sources`, {
      headers: { authorization: `Bearer ${created.key}`, 'x-workspace-id': DEFAULT_WORKSPACE_ID },
    });

    expect(await response.text()).toContain('from a script');
    expect((await app.call('GET', '/sources')).text).not.toContain('from a script');
  });

  it.each([
    ['without its prefix', (key: string) => key.slice(4)],
    ['cut short', (key: string) => key.slice(0, -1)],
    ['made longer', (key: string) => `${key}a`],
    ['that is only the display prefix', (key: string) => key.slice(0, 12)],
    ['that is the stored hash', (key: string) => createHash('sha256').update(key).digest('hex')],
  ])('is refused %s', async (_name, change) => {
    const created = await create();

    expect((await withKey(change(created.key), 'GET', '/sources')).status).toBe(401);
  });

  it('is refused from the first request after it is revoked', async () => {
    const created = await create();
    expect((await withKey(created.key, 'GET', '/sources')).status).toBe(200);

    const revoked = await asUser('POST', `/api-keys/${created.id}/revoke`);

    expect(revoked.status, revoked.text).toBe(200);
    expect((await withKey(created.key, 'GET', '/sources')).status).toBe(401);
  });

  it('keeps the first revocation time when revoked again', async () => {
    const created = await create();
    const first = await asUser('POST', `/api-keys/${created.id}/revoke`);
    const second = await asUser('POST', `/api-keys/${created.id}/revoke`);

    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect((await stored(created.id))['revoked_at']).not.toBeNull();
  });

  it('answers 404 for a key that does not exist', async () => {
    expect((await asUser('POST', `/api-keys/${randomUUID()}/revoke`)).status).toBe(404);
  });
});

describe('an API key', () => {
  it('cannot create a key, or revoke another or itself', async () => {
    const mine = await create('mine');
    const other = await create('other');
    const before = await count();

    for (const [path, body] of [
      ['/api-keys', { name: 'more' }],
      [`/api-keys/${other.id}/revoke`, undefined],
      [`/api-keys/${mine.id}/revoke`, undefined],
    ] as const) {
      expect((await withKey(mine.key, 'POST', path, body)).status, path).toBe(403);
    }

    expect(await count()).toBe(before);
    expect((await stored(mine.id))['revoked_at']).toBeNull();
    expect((await stored(other.id))['revoked_at']).toBeNull();
  });
});

describe('last use', () => {
  const lastUse = async (id: string) => {
    const { rows } = await app.db.execute<{ age: number | null }>(
      sql`SELECT extract(epoch FROM now() - last_used_at)::float AS age
          FROM api_keys WHERE id = ${id}`,
    );
    return rows[0]?.age ?? null;
  };
  const useAfter = async (seconds: number) => {
    const created = await create();
    await app.db.execute(
      sql`UPDATE api_keys SET last_used_at = now() - make_interval(secs => ${seconds})
          WHERE id = ${created.id}`,
    );
    await withKey(created.key, 'GET', '/sources');
    return lastUse(created.id);
  };

  it('is empty until the key is used, and then set', async () => {
    const created = await create();
    expect(await lastUse(created.id)).toBeNull();

    await withKey(created.key, 'GET', '/sources');

    expect(await lastUse(created.id)).toBeLessThan(5);
  });

  it('is not written again within a minute', async () => {
    expect(await useAfter(30)).toBeGreaterThanOrEqual(30);
  });

  it('is written again after a minute', async () => {
    expect(await useAfter(90)).toBeLessThan(5);
  });

  it('is not changed by a revoked key', async () => {
    const created = await create();
    await asUser('POST', `/api-keys/${created.id}/revoke`);

    await withKey(created.key, 'GET', '/sources');

    expect(await lastUse(created.id)).toBeNull();
  });
});

describe('pnpm api-key:create', () => {
  const cli = fileURLToPath(
    new URL('../../../../packages/db/dist/api-key-cli.js', import.meta.url),
  );
  const run = (...args: string[]) =>
    promisify(execFile)(process.execPath, [cli, ...args], {
      env: { ...process.env, DATABASE_URL: app.config.databaseUrl },
    });
  const printed = (output: string) => /^hlk_\S+$/m.exec(output)?.[0] ?? '';

  it('makes a working key of the default workspace, with no creator', async () => {
    const { stdout } = await run('--name', 'from the command line');

    const key = printed(stdout);
    expect(key).toMatch(KEY);
    const list = await withKey(key, 'GET', '/api-keys');
    expect(list.status, list.text).toBe(200);
    expect(list.body).toContainEqual(
      expect.objectContaining({ name: 'from the command line', createdByName: null }),
    );
  });

  it('can name another workspace', async () => {
    const { stdout } = await run('--name', 'theirs', '--workspace', workspaceId);

    expect((await withKey(printed(stdout), 'GET', '/api-keys')).text).toContain('theirs');
    expect((await asUser('GET', '/api-keys')).text).toContain('theirs');
  });

  it.each([
    ['no name', []],
    ['an unknown workspace', ['--name', 'n', '--workspace', randomUUID()]],
    ['a workspace that is not an ID', ['--name', 'n', '--workspace', 'default']],
  ])('makes nothing with %s', async (_what, args) => {
    const before = await count();

    await expect(run(...args)).rejects.toThrow();

    expect(await count()).toBe(before);
  });
});
