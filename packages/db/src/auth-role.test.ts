/**
 * What the dashboard's database login can reach. Roles belong to the whole server, so
 * each run uses a login of its own and drops it, and never touches a real one.
 */
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AUTH_GROUP_ROLE, createAuthLogin } from './auth-login.js';
import { createTestDatabase, type TestDatabase } from './test-database.js';

let database: TestDatabase;
let client: pg.Client;
const login = `test_auth_${randomBytes(6).toString('hex')}`;
const password = randomBytes(24).toString('base64url');

beforeAll(async () => {
  database = await createTestDatabase();
  await createAuthLogin(database.url, { name: login, password });
  const url = new URL(database.url);
  url.username = login;
  url.password = password;
  client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
});

afterAll(async () => {
  await client.end();
  const admin = new pg.Client({ connectionString: database.url });
  await admin.connect();
  await admin.query(`DROP ROLE ${login}`);
  await admin.end();
  await database.drop();
});

describe("the dashboard's database login", () => {
  it('can use the auth tables', async () => {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO auth.users (name, email) VALUES ('n', 'a@example.test') RETURNING id`,
    );
    await client.query(
      `INSERT INTO auth.sessions (user_id, token, expires_at) VALUES ($1, 't', now())`,
      [rows[0]?.id],
    );
    await client.query(`UPDATE auth.users SET name = 'm'`);
    await client.query('DELETE FROM auth.users');
  });

  it.each([
    'workspaces',
    'sources',
    'destinations',
    'routes',
    'events',
    'deliveries',
    'delivery_attempts',
    'destination_circuits',
    'workspace_members',
  ])('cannot read or change %s', async (table) => {
    for (const statement of [`SELECT * FROM public.${table}`, `DELETE FROM public.${table}`]) {
      await expect(client.query(statement)).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('cannot read the record of migrations, create tables or take on another role', async () => {
    for (const statement of [
      'SELECT * FROM drizzle.__drizzle_migrations',
      'CREATE TABLE auth.mine (id int)',
      'CREATE TABLE public.mine (id int)',
      'CREATE ROLE another',
    ]) {
      await expect(client.query(statement), statement).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('has no powers beyond that membership', async () => {
    const { rows } = await client.query(
      `SELECT rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls AS elevated
       FROM pg_roles WHERE rolname = current_user`,
    );
    expect(rows).toEqual([{ elevated: false }]);
  });

  it('can be given a new password', async () => {
    await expect(
      createAuthLogin(database.url, { name: login, password: randomBytes(24).toString('hex') }),
    ).resolves.toBeUndefined();
    await createAuthLogin(database.url, { name: login, password });
  });

  it.each([
    ['the role that runs migrations', () => new URL(database.url).username],
    ['the group role itself', () => AUTH_GROUP_ROLE],
    ['a name that is not plain', () => 'x"; DROP TABLE sources; --'],
  ])('is never made out of %s', async (_what, name) => {
    await expect(createAuthLogin(database.url, { name: name(), password })).rejects.toThrow();
  });

  it('needs a password of some length', async () => {
    await expect(
      createAuthLogin(database.url, { name: `${login}_x`, password: 'short' }),
    ).rejects.toThrow('at least 16 characters');
  });
});
