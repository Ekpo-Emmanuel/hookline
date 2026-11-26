import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { DEFAULT_WORKSPACE_ID } from '@hookline/db';
import { signDashboardToken, type TokenClaims } from '@hookline/shared/dashboard-token';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestApp } from '../test-app.js';
import { createUser } from '../testing/seed.js';

/** A made-up GitHub ID. */
const OWNER = '1000001';

let app: Awaited<ReturnType<typeof startTestApp>>;

beforeAll(async () => {
  app = await startTestApp({ DEFAULT_WORKSPACE_OWNER_GITHUB_ID: OWNER });
});

afterAll(async () => {
  await app.stop();
});

beforeEach(async () => {
  await app.db.execute(sql`DELETE FROM auth.users`);
});

const token = async (claims: TokenClaims, key = app.dashboardPrivateKey) =>
  `Bearer ${await signDashboardToken(key, claims)}`;

async function ask(userId: string, body?: unknown) {
  return app.admin(
    'POST',
    '/dashboard/workspace',
    body,
    await token({ purpose: 'onboarding', userId }),
  );
}

async function workspaceOf(userId: string): Promise<string> {
  const response = await ask(userId);
  expect(response.status, response.text).toBe(200);
  return (response.body as { workspaceId: string }).workspaceId;
}

const sources = async (userId: string, workspaceId: string) =>
  app.admin(
    'GET',
    '/sources',
    undefined,
    await token({ purpose: 'management', userId, workspaceId }),
  );

describe('POST /dashboard/workspace', () => {
  it('does not give the default workspace to whoever signs in first', async () => {
    const stranger = await createUser(app.db, '1000002');

    expect(await workspaceOf(stranger)).not.toBe(DEFAULT_WORKSPACE_ID);
    // The owner, arriving later, still gets it.
    expect(await workspaceOf(await createUser(app.db, OWNER))).toBe(DEFAULT_WORKSPACE_ID);
  });

  it('gives each other user a workspace of their own, once', async () => {
    const first = await createUser(app.db);
    const second = await createUser(app.db);

    const mine = await workspaceOf(first);

    expect(await workspaceOf(first)).toBe(mine);
    expect(await workspaceOf(second)).not.toBe(mine);
  });

  it('makes one workspace when first requests arrive together', async () => {
    const userId = await createUser(app.db);
    const count = async () =>
      (await app.db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM workspaces`)).rows[0]
        ?.n ?? 0;
    const before = await count();
    const waiting = async () =>
      (
        await app.db.execute<{ n: number }>(
          sql`SELECT count(*)::int AS n FROM pg_stat_activity
              WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        )
      ).rows[0]?.n ?? 0;

    // New workspaces are held back until all four requests are waiting, so that they
    // overlap for certain.
    let answering: Promise<string[]> | undefined;
    await app.db.transaction(async (tx) => {
      await tx.execute(sql`LOCK TABLE workspaces IN EXCLUSIVE MODE`);
      answering = Promise.all(Array.from({ length: 4 }, () => workspaceOf(userId)));
      await expect.poll(waiting, { timeout: 10_000 }).toBe(4);
    });
    const answers = (await answering) ?? [];

    expect(new Set(answers).size).toBe(1);
    expect(await count()).toBe(before + 1);
  });

  it('refuses a user without a GitHub account, and an unknown one', async () => {
    const userId = await createUser(app.db);
    await app.db.execute(sql`DELETE FROM auth.accounts WHERE user_id = ${userId}`);

    expect((await ask(userId)).status).toBe(401);
    expect((await ask(randomUUID())).status).toBe(401);
  });

  it('takes nothing from the body', async () => {
    const userId = await createUser(app.db);

    const response = await ask(userId, { workspaceId: DEFAULT_WORKSPACE_ID, githubId: OWNER });

    expect(response.status).toBe(200);
    expect(response.body).not.toEqual({ workspaceId: DEFAULT_WORKSPACE_ID });
  });

  it('accepts only an onboarding token of the dashboard', async () => {
    const userId = await createUser(app.db);
    const refused = [
      null,
      `Bearer ${app.config.adminApiKey}`,
      await token({ purpose: 'management', userId, workspaceId: DEFAULT_WORKSPACE_ID }),
      await token({ purpose: 'onboarding', userId }, generateKeyPairSync('ed25519').privateKey),
    ];

    for (const authorization of refused) {
      const response = await app.admin('POST', '/dashboard/workspace', undefined, authorization);
      expect(response.status).toBe(401);
    }
  });
});

describe("a user's token on the management API", () => {
  it('works while the user is a member, and stops as soon as they are not', async () => {
    const userId = await createUser(app.db);
    const workspaceId = await workspaceOf(userId);
    expect((await sources(userId, workspaceId)).status).toBe(200);

    await app.db.execute(sql`DELETE FROM workspace_members WHERE user_id = ${userId}`);

    expect((await sources(userId, workspaceId)).status).toBe(401);
  });

  it('is refused when it is an onboarding token', async () => {
    const userId = await createUser(app.db);
    await workspaceOf(userId);

    const response = await app.admin(
      'GET',
      '/sources',
      undefined,
      await token({ purpose: 'onboarding', userId }),
    );

    expect(response.status).toBe(401);
  });

  it('is refused by an API that has no public key', async () => {
    const userId = await createUser(app.db);
    const workspaceId = await workspaceOf(userId);
    const without = await startTestApp({ DASHBOARD_TOKEN_PUBLIC_KEY: '' });
    try {
      const response = await without.admin(
        'GET',
        '/sources',
        undefined,
        await token({ purpose: 'management', userId, workspaceId }),
      );
      expect(response.status).toBe(401);
    } finally {
      await without.stop();
    }
  });
});
