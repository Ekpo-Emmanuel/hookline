/** The seeded local development user, and what the API makes of it. */
import { randomUUID } from 'node:crypto';
import { seedLocalDevUser } from '@hookline/db';
import { signDashboardToken } from '@hookline/shared/dashboard-token';
import { LOCAL_DEV_USER, LOCAL_DEV_WORKSPACE } from '@hookline/shared/local-only';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestApp } from './test-app.js';

let app: Awaited<ReturnType<typeof startTestApp>>;

beforeAll(async () => {
  app = await startTestApp();
});

afterAll(async () => {
  await app.stop();
});

beforeEach(async () => {
  await app.db.execute(sql`DELETE FROM auth.users`);
  await app.db.execute(sql`DELETE FROM workspaces WHERE id = ${LOCAL_DEV_WORKSPACE.id}`);
});

const counts = async () =>
  (
    await app.db.execute(sql`SELECT
      (SELECT count(*)::int FROM auth.users) AS users,
      (SELECT count(*)::int FROM auth.accounts) AS accounts,
      (SELECT count(*)::int FROM workspaces) AS workspaces,
      (SELECT count(*)::int FROM workspace_members) AS members`)
  ).rows[0];

const askForWorkspace = async () =>
  app.call(
    'POST',
    '/dashboard/workspace',
    undefined,
    `Bearer ${await signDashboardToken(app.dashboardPrivateKey, {
      purpose: 'onboarding',
      userId: LOCAL_DEV_USER.id,
    })}`,
  );

describe('seeding the local development user', () => {
  it('makes one user, account, workspace and membership, however often it runs', async () => {
    await seedLocalDevUser(app.db);
    const once = await counts();

    await seedLocalDevUser(app.db);

    expect(await counts()).toEqual(once);
    expect(once).toMatchObject({ users: 1, accounts: 1, members: 1 });
  });

  it('gives the API its own workspace, not the default one', async () => {
    await seedLocalDevUser(app.db);

    const answer = await askForWorkspace();

    expect(answer.status, answer.text).toBe(200);
    expect(answer.body).toEqual({ workspaceId: LOCAL_DEV_WORKSPACE.id });
  });

  it('is needed: without it the API makes nothing for that ID', async () => {
    const before = await counts();

    expect((await askForWorkspace()).status).toBe(401);
    expect(await counts()).toEqual(before);
  });

  it('stops if another user holds its email', async () => {
    await app.db.execute(
      sql`INSERT INTO auth.users (id, name, email) VALUES (${randomUUID()}, 'x', ${LOCAL_DEV_USER.email})`,
    );

    await expect(seedLocalDevUser(app.db)).rejects.toThrow();
    expect(await counts()).toMatchObject({ users: 1, accounts: 0, members: 0 });
  });

  it('stops if its user has another account too', async () => {
    await seedLocalDevUser(app.db);
    await app.db.execute(
      sql`INSERT INTO auth.accounts (user_id, provider_id, account_id)
          VALUES (${LOCAL_DEV_USER.id}, 'github', '1')`,
    );

    await expect(seedLocalDevUser(app.db)).rejects.toThrow('exactly its own account');
  });
});
