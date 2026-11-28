import { randomUUID } from 'node:crypto';
import { DEFAULT_WORKSPACE_ID, destinations, sources } from '@hookline/db';
import { decryptSecret } from '@hookline/shared/secrets';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { single } from './row-id.js';
import { hashIngestToken } from './sources/ingest-token.js';
import { startTestApp } from './test-app.js';

let app: Awaited<ReturnType<typeof startTestApp>>;

beforeAll(async () => {
  app = await startTestApp();
});

afterAll(async () => {
  await app.stop();
});

interface Created {
  id: string;
  ingestUrl: string;
  signingSecret: string;
}

async function create(path: string, body: unknown): Promise<Created> {
  const response = await app.call('POST', path, body);
  expect(response.status).toBe(201);
  return response.body as Created;
}

const storedSource = async (id: string) =>
  single(await app.db.select().from(sources).where(eq(sources.id, id)));

const decryptSourceSecret = (stored: string, rowId: string) =>
  decryptSecret(stored, app.config.secretEncryptionKey, {
    table: 'sources',
    column: 'signing_secret_encrypted',
    rowId,
  });

// The API needs no cookies, so that none can leak to or from another site.
describe('cookies', () => {
  it('are never set by the API', async () => {
    for (const [path, method] of [
      ['/sources', 'GET'],
      ['/i/unknown', 'POST'],
      ['/dashboard/workspace', 'POST'],
      ['/nothing-here', 'GET'],
    ] as const) {
      for (const headers of [{}, { authorization: `Bearer ${app.apiKey}` }]) {
        const response = await fetch(`${app.baseUrl}${path}`, { method, headers });
        expect(response.headers.getSetCookie(), `${method} ${path}`).toEqual([]);
      }
    }
  });
});

describe('management access', () => {
  it.each([
    ['GET', '/sources'],
    ['POST', '/sources'],
    ['PUT', `/sources/${randomUUID()}/signing-secret`],
    ['GET', '/destinations'],
    ['POST', '/destinations'],
    ['GET', '/routes'],
    ['POST', '/routes'],
    ['DELETE', `/routes/${randomUUID()}`],
  ])('is required for %s %s', async (method, path) => {
    const missing = await app.call(method, path, undefined, null);
    const wrong = await app.call(method, path, undefined, `Bearer ${'x'.repeat(64)}`);

    expect([missing.status, wrong.status]).toEqual([401, 401]);
  });
});

describe('sources', () => {
  it('return the ingest URL once and store only the token hash', async () => {
    const created = await create('/sources', { name: 'billing', provider: 'stripe' });

    expect(created.ingestUrl).toMatch(/^https:\/\/hooks\.example\.test\/i\/[\w-]{43}$/);
    const token = created.ingestUrl.split('/').at(-1) ?? '';
    const stored = await storedSource(created.id);
    expect(stored.ingestTokenHash).toBe(hashIngestToken(token));
    expect(stored.workspaceId).toBe(DEFAULT_WORKSPACE_ID);
    expect(JSON.stringify(stored)).not.toContain(token);

    const list = await app.call('GET', '/sources');
    expect(list.text).not.toContain(token);
    expect(list.text).not.toContain(stored.ingestTokenHash);
  });

  it('encrypt the signing secret before storing it', async () => {
    const created = await create('/sources', {
      name: 'code',
      provider: 'github',
      signingSecret: 'plain-github-secret',
    });

    const stored = await storedSource(created.id);
    expect(JSON.stringify(stored)).not.toContain('plain-github-secret');
    expect(decryptSourceSecret(stored.signingSecretEncrypted ?? '', created.id)).toBe(
      'plain-github-secret',
    );

    const list = await app.call('GET', '/sources');
    expect(list.text).not.toContain('plain-github-secret');
    expect(list.text).not.toContain(stored.signingSecretEncrypted);
  });

  it('accept the signing secret later, even with an uppercase ID in the path', async () => {
    const created = await create('/sources', { name: 'later', provider: 'stripe' });
    expect(created).toMatchObject({ hasSigningSecret: false });
    expect((await storedSource(created.id)).signingSecretEncrypted).toBeNull();

    const response = await app.call('PUT', `/sources/${created.id.toUpperCase()}/signing-secret`, {
      signingSecret: 'whsec_later',
    });

    expect(response.status).toBe(204);
    const stored = await storedSource(created.id);
    expect(decryptSourceSecret(stored.signingSecretEncrypted ?? '', created.id)).toBe(
      'whsec_later',
    );
  });

  it('return 404 when setting the secret of an unknown source', async () => {
    const response = await app.call('PUT', `/sources/${randomUUID()}/signing-secret`, {
      signingSecret: 'whsec_x',
    });

    expect(response.status).toBe(404);
  });

  it.each([
    ['an unknown provider', { name: 'a', provider: 'paypal' }],
    ['a blank name', { name: '  ', provider: 'stripe' }],
    ['a NUL in the name', { name: 'a\0b', provider: 'stripe' }],
    ['a padded secret', { name: 'a', provider: 'stripe', signingSecret: ' whsec_x' }],
    ['an empty secret', { name: 'a', provider: 'stripe', signingSecret: '' }],
    ['a workspace ID', { name: 'a', provider: 'stripe', workspaceId: randomUUID() }],
    ['no body', undefined],
  ])('reject %s', async (_name, body) => {
    expect((await app.call('POST', '/sources', body)).status).toBe(400);
  });

  it('do not echo a rejected secret', async () => {
    const response = await app.call('POST', '/sources', {
      name: 'a',
      provider: 'stripe',
      signingSecret: ' do-not-echo ',
    });

    expect(response.text).not.toContain('do-not-echo');
  });
});

describe('destinations', () => {
  it('generate a signing secret, return it once and store it encrypted', async () => {
    const created = await create('/destinations', {
      name: 'orders',
      url: 'https://example.com/hook',
    });

    expect(created.signingSecret).toMatch(/^hlsec_[\w-]{43}$/);
    const stored = single(
      await app.db.select().from(destinations).where(eq(destinations.id, created.id)),
    );
    expect(JSON.stringify(stored)).not.toContain(created.signingSecret);
    expect(
      decryptSecret(stored.signingSecretEncrypted, app.config.secretEncryptionKey, {
        table: 'destinations',
        column: 'signing_secret_encrypted',
        rowId: created.id,
      }),
    ).toBe(created.signingSecret);

    const list = await app.call('GET', '/destinations');
    expect(list.text).not.toContain(created.signingSecret);
    expect(list.text).not.toContain(stored.signingSecretEncrypted);
  });

  it.each(['http://example.com/', 'https://169.254.169.254/', 'https://localhost/'])(
    'reject %s outside development and store nothing',
    async (url) => {
      const before = await app.db.select().from(destinations);

      const response = await app.call('POST', '/destinations', { name: 'bad', url });

      expect(response.status).toBe(400);
      expect(await app.db.select().from(destinations)).toHaveLength(before.length);
    },
  );
});

describe('routes', () => {
  async function createPair() {
    const source = await create('/sources', { name: 's', provider: 'github' });
    const destination = await create('/destinations', {
      name: 'd',
      url: 'https://example.com/hook',
    });
    return { sourceId: source.id, destinationId: destination.id };
  }

  it('can be created, listed and removed', async () => {
    const pair = await createPair();

    const created = await create('/routes', pair);

    expect((await app.call('GET', '/routes')).text).toContain(created.id);
    expect((await app.call('DELETE', `/routes/${created.id}`)).status).toBe(204);
    expect((await app.call('GET', '/routes')).text).not.toContain(created.id);
    expect((await app.call('DELETE', `/routes/${created.id}`)).status).toBe(404);
  });

  it('return 409 for a repeated route', async () => {
    const pair = await createPair();
    await create('/routes', pair);

    expect((await app.call('POST', '/routes', pair)).status).toBe(409);
  });

  it.each(['sourceId', 'destinationId'])('return 404 for an unknown %s', async (field) => {
    const pair = { ...(await createPair()), [field]: randomUUID() };

    expect((await app.call('POST', '/routes', pair)).status).toBe(404);
  });

  it('reject an ID that is not a UUID', async () => {
    expect((await app.call('DELETE', '/routes/1')).status).toBe(400);
  });
});

describe('delivery-loop protection', () => {
  it("rejects a destination on Hookline's own host and stores nothing", async () => {
    const before = await app.db.select().from(destinations);

    const response = await app.call('POST', '/destinations', {
      name: 'loop',
      url: `${app.config.publicBaseUrl}/i/some-token`,
    });

    expect(response.status).toBe(400);
    expect(response.text).toContain('Hookline itself');
    expect(await app.db.select().from(destinations)).toHaveLength(before.length);
  });
});
