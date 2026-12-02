/**
 * The local development sign-in, with the real Better Auth, the real tables and the
 * dashboard's limited database login.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { createAuthLogin, createDatabase, seedLocalDevUser } from '@hookline/db';
import { createTestDatabase, type TestDatabase } from '@hookline/db/testing';
import { LOCAL_DEV_USER } from '@hookline/shared/local-only';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { devLoginWarning, loadAuthConfig } from './auth-config';
import { type Auth, authDatabase, createAuth, sessionUser } from './auth-server';
import {
  type LocalDevApi,
  localDevLogin,
  localDevRefusal,
  signInLocalDevWith,
} from './local-dev-login';

const BASE = 'http://127.0.0.1:3001';
const GOOD = { host: '127.0.0.1:3001', origin: BASE };

const environment = (changes: Record<string, string> = {}) => ({
  AUTH_DATABASE_URL: 'postgres://unused',
  BETTER_AUTH_SECRET: 'test-secret-0123456789abcdef-0123456789',
  BETTER_AUTH_URL: BASE,
  LOCAL_ONLY_DEV_LOGIN: 'enabled',
  ...changes,
});
const GITHUB = {
  GITHUB_CLIENT_ID: 'test-client',
  GITHUB_CLIENT_SECRET: 'private-value',
  ALLOWED_GITHUB_IDS: '2000001',
};
const ON = loadAuthConfig(environment());
const OFF = loadAuthConfig(environment({ ...GITHUB, LOCAL_ONLY_DEV_LOGIN: '' }));

let database: TestDatabase;
let owner: pg.Client;
let pool: pg.Pool;
const login = `test_dev_${randomBytes(6).toString('hex')}`;
const password = randomBytes(24).toString('hex');

beforeAll(async () => {
  database = await createTestDatabase();
  await createAuthLogin(database.url, { name: login, password });
  owner = new pg.Client({ connectionString: database.url });
  await owner.connect();
  const url = new URL(database.url);
  url.username = login;
  url.password = password;
  pool = new pg.Pool({ connectionString: url.toString(), max: 3 });
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterAll(async () => {
  vi.restoreAllMocks();
  await pool.end();
  await owner.query(`DROP ROLE ${login}`);
  await owner.end();
  await database.drop();
});

async function seed() {
  const connection = createDatabase(database.url, { max: 1 });
  try {
    await seedLocalDevUser(connection.db);
  } finally {
    await connection.pool.end();
  }
}

beforeEach(async () => {
  await owner.query('DELETE FROM auth.users');
});

const authFor = (config = ON) =>
  createAuth({ config, db: authDatabase(pool), secureCookies: true });

/** An instance with the plugin registered although the setting is off. */
const forcedOn = () =>
  createAuth({
    config: OFF,
    db: authDatabase(pool),
    secureCookies: true,
    plugins: [localDevLogin(OFF)],
  });

const api = (auth: Auth) => auth.api as unknown as Partial<LocalDevApi>;

async function signIn(auth: Auth, headers: Record<string, string> = GOOD) {
  const call = api(auth).signInLocalDev;
  if (!call) throw new Error('no endpoint');
  const result = await call({ headers: new Headers(headers), returnHeaders: true });
  return result.headers.getSetCookie();
}

const sessionCookie = (cookies: string[]) =>
  cookies.find((cookie) => cookie.startsWith('__Secure-hookline.session_token=')) ?? '';

const userOf = (auth: Auth, cookie: string, config = ON) =>
  sessionUser(
    auth,
    authDatabase(pool),
    config,
    new Headers({ cookie: cookie.split(';')[0] ?? '' }),
  );

async function rows() {
  const { rows: found } = await owner.query<Record<string, number>>(
    `SELECT (SELECT count(*)::int FROM auth.users) AS users,
            (SELECT count(*)::int FROM auth.accounts) AS accounts,
            (SELECT count(*)::int FROM auth.sessions) AS sessions`,
  );
  return found[0];
}

describe('the settings', () => {
  const load = (changes: Record<string, string>) => () => loadAuthConfig(environment(changes));

  it('has the local sign-in off by default, and still requires GitHub', () => {
    const plain = { ...environment(GITHUB), LOCAL_ONLY_DEV_LOGIN: undefined };
    expect(loadAuthConfig(plain)).toMatchObject({ devLogin: false, githubEnabled: true });

    for (const name of Object.keys(GITHUB)) {
      expect(load({ ...GITHUB, LOCAL_ONLY_DEV_LOGIN: '', [name]: '' })).toThrow(name);
    }
    expect(load({ LOCAL_ONLY_DEV_LOGIN: '' })).toThrow('GITHUB_CLIENT_ID');
  });

  it('may run without any GitHub setting while it is on', () => {
    expect(ON).toMatchObject({ devLogin: true, githubEnabled: false });
  });

  it('keeps GitHub sign-in when its settings are there too', () => {
    expect(loadAuthConfig(environment(GITHUB))).toMatchObject({
      devLogin: true,
      githubEnabled: true,
    });
  });

  it.each(Object.keys(GITHUB))('stops startup for GitHub settings without %s', (name) => {
    expect(load({ ...GITHUB, [name]: '' })).toThrow(name);
    expect(load({ ...GITHUB, [name]: '' })).not.toThrow('private-value');
  });

  it.each(['true', '1', 'ENABLED'])('stops startup for the value %s', (value) => {
    expect(load({ ...GITHUB, LOCAL_ONLY_DEV_LOGIN: value })).toThrow('LOCAL_ONLY_DEV_LOGIN');
  });

  it('stops startup while the dashboard has a public address', () => {
    expect(load({ ...GITHUB, BETTER_AUTH_URL: 'https://hookline.example.com' })).toThrow(
      'BETTER_AUTH_URL must be on',
    );
  });

  it('warns loudly while it is on, and says nothing while it is off', () => {
    expect(devLoginWarning(OFF)).toBeNull();
    const warning = devLoginWarning(ON);
    expect(warning).toContain('LOCAL-ONLY ALLOWANCE ENABLED: LOCAL_ONLY_DEV_LOGIN');
    expect(warning).toContain('WITHOUT A PASSWORD');
    expect(warning).toContain('127.0.0.1 only');
  });
});

describe('while it is off', () => {
  it('has no endpoint', () => {
    expect(api(authFor(OFF)).signInLocalDev).toBeUndefined();
  });

  it('refuses every request, even a good one', () => {
    expect(localDevRefusal(OFF, new Headers(GOOD))).toBe('off');
  });

  it('creates no session even if the endpoint were there', async () => {
    await seed();

    await expect(signIn(forcedOn())).rejects.toThrow('refused');
    expect(await rows()).toMatchObject({ sessions: 0 });
  });

  it('serves no sign-in over HTTP', async () => {
    await seed();

    const response = await authFor(OFF).handler(
      new Request(`${BASE}/api/auth/local-dev/sign-in`, { method: 'POST', headers: GOOD }),
    );

    expect(response.status).toBe(404);
    expect(await rows()).toMatchObject({ sessions: 0 });
  });
});

describe('while it is on', () => {
  it('signs in the seeded user with a host-only cookie that lasts 24 hours', async () => {
    await seed();
    const auth = authFor();

    const cookie = sessionCookie(await signIn(auth));

    expect(cookie).toMatch(/; Max-Age=86400(;|$)/i);
    expect(cookie).toMatch(/; HttpOnly/i);
    expect(cookie).toMatch(/; Secure/i);
    expect(cookie).not.toMatch(/;\s*domain\s*=/i);
    expect(await userOf(auth, cookie)).toEqual({ userId: LOCAL_DEV_USER.id, localDev: true });
    expect(await rows()).toEqual({ users: 1, accounts: 1, sessions: 1 });
  });

  it.each([
    ['a public Host', { host: 'hookline.example.com' }],
    ['a forwarded public host', { 'x-forwarded-host': 'hookline.example.com' }],
    ['an original public host', { 'x-original-host': 'hookline.example.com' }],
    ['an X-Host', { 'x-host': 'hookline.example.com' }],
    ['a forwarding server', { 'x-forwarded-server': 'hookline.example.com' }],
    ['a Forwarded header', { forwarded: 'host=hookline.example.com' }],
    ["another site's Origin", { origin: 'https://evil.example.com' }],
  ])('creates no session for %s', async (_name, changes) => {
    await seed();

    await expect(signIn(authFor(), { ...GOOD, ...changes })).rejects.toThrow('refused');
    expect(await rows()).toMatchObject({ sessions: 0 });
  });

  it.each(['host', 'origin'])('creates no session without %s', async (name) => {
    await seed();
    const headers = Object.fromEntries(Object.entries(GOOD).filter(([key]) => key !== name));

    await expect(signIn(authFor(), headers)).rejects.toThrow('refused');
    expect(await rows()).toMatchObject({ sessions: 0 });
  });

  it('takes no user from the request, and never makes one', async () => {
    await seed();
    await owner.query(
      `INSERT INTO auth.users (id, name, email) VALUES ($1, 'other', 'other@example.test')`,
      [randomUUID()],
    );
    const before = await rows();
    const auth = authFor();

    for (let attempt = 0; attempt < 3; attempt += 1) await signIn(auth);

    expect(await rows()).toEqual({ ...before, sessions: 3 });
    const { rows: owners } = await owner.query('SELECT DISTINCT user_id FROM auth.sessions');
    expect(owners).toEqual([{ user_id: LOCAL_DEV_USER.id }]);
  });

  it('fails without creating anything when the user was not seeded', async () => {
    await expect(signIn(authFor())).rejects.toThrow('refused');
    expect(await rows()).toEqual({ users: 0, accounts: 0, sessions: 0 });
  });

  it('refuses the seeded ID once it has another account', async () => {
    await seed();
    await owner.query(
      `INSERT INTO auth.accounts (user_id, provider_id, account_id) VALUES ($1, 'github', '1')`,
      [LOCAL_DEV_USER.id],
    );

    await expect(signIn(authFor())).rejects.toThrow('refused');
    expect(await rows()).toMatchObject({ sessions: 0 });
  });
});

/**
 * The action and the plugin each check the request. Each test below keeps one of the two
 * copies from being the only one that works: removing either must fail a test.
 */
describe('the action and the plugin check the request apart', () => {
  const BAD = [
    ['a public Host', { ...GOOD, host: 'hookline.example.com' }],
    ['a forwarded public host', { ...GOOD, 'x-forwarded-host': 'hookline.example.com' }],
    ["another site's Origin", { ...GOOD, origin: 'https://evil.example.com' }],
  ] as const;

  it.each(BAD)('the action refuses %s before it reaches the plugin', async (_name, headers) => {
    const reached = vi.fn(() => Promise.resolve({ headers: new Headers() }));

    expect(await signInLocalDevWith({ signInLocalDev: reached }, ON, new Headers(headers))).toBe(
      false,
    );
    expect(reached).not.toHaveBeenCalled();
  });

  it('the action refuses while the setting is off, before it reaches the plugin', async () => {
    const reached = vi.fn(() => Promise.resolve({ headers: new Headers() }));

    expect(await signInLocalDevWith({ signInLocalDev: reached }, OFF, new Headers(GOOD))).toBe(
      false,
    );
    expect(reached).not.toHaveBeenCalled();
  });

  it('the action passes a good request to the plugin', async () => {
    const reached = vi.fn(() => Promise.resolve({ headers: new Headers() }));

    expect(await signInLocalDevWith({ signInLocalDev: reached }, ON, new Headers(GOOD))).toBe(true);
    expect(reached).toHaveBeenCalledOnce();
  });

  it.each(BAD)('the plugin alone refuses %s, called without the action', async (_name, headers) => {
    await seed();

    await expect(signIn(authFor(), headers)).rejects.toThrow('refused');
    expect(await rows()).toMatchObject({ sessions: 0 });
  });

  it('the plugin alone refuses while the setting is off', async () => {
    await seed();

    await expect(signIn(forcedOn())).rejects.toThrow('refused');
    expect(await rows()).toMatchObject({ sessions: 0 });
  });

  it('the action and the plugin together sign in a good request', async () => {
    await seed();
    const api = authFor().api as unknown as LocalDevApi;

    expect(await signInLocalDevWith(api, ON, new Headers(GOOD))).toBe(true);
    expect(await rows()).toMatchObject({ sessions: 1 });
  });
});

describe('a local development session', () => {
  const signedIn = async () => {
    await seed();
    const auth = authFor();
    return { auth, cookie: sessionCookie(await signIn(auth)) };
  };

  it('ends as soon as the setting is off', async () => {
    const { cookie } = await signedIn();

    expect(await userOf(authFor(OFF), cookie, OFF)).toBeUndefined();
  });

  it.each([
    ['gains a GitHub account, even a listed one', "('github', '2000001')"],
    ['gains any other account', "('other', 'x')"],
  ])('ends once its user %s', async (_name, account) => {
    const { auth, cookie } = await signedIn();
    await owner.query(
      `INSERT INTO auth.accounts (user_id, provider_id, account_id)
       SELECT $1::uuid, provider, id FROM (VALUES ${account}) AS added (provider, id)`,
      [LOCAL_DEV_USER.id],
    );
    const listed = loadAuthConfig(environment(GITHUB));

    expect(await userOf(auth, cookie, listed)).toBeUndefined();
  });

  it.each([
    ["has the local account's provider but another ID", 'account_id', 'other'],
    ['has another provider', 'provider_id', 'other'],
  ])('ends once its account %s', async (_name, column, value) => {
    const { auth, cookie } = await signedIn();
    await owner.query(`UPDATE auth.accounts SET ${column} = $1`, [value]);

    expect(await userOf(auth, cookie)).toBeUndefined();
  });

  it('is the only one that needs no GitHub account', async () => {
    const { auth, cookie } = await signedIn();
    // The same session, moved to another user with the same kind of account.
    const other = randomUUID();
    await owner.query(
      `INSERT INTO auth.users (id, name, email) VALUES ($1, 'other', 'other@example.test')`,
      [other],
    );
    await owner.query('UPDATE auth.accounts SET user_id = $1', [other]);
    await owner.query('UPDATE auth.sessions SET user_id = $1', [other]);

    expect(await userOf(auth, cookie)).toBeUndefined();
  });

  it('is ended by signing out', async () => {
    const { auth, cookie } = await signedIn();

    await auth.api.signOut({ headers: new Headers({ cookie: cookie.split(';')[0] ?? '' }) });

    expect(await userOf(auth, cookie)).toBeUndefined();
    expect(await rows()).toMatchObject({ sessions: 0 });
  });
});
