/**
 * Signing in, with the real Better Auth, the real tables and the dashboard's limited
 * database login. Only GitHub is fake: its three endpoints are answered here. All
 * accounts and IDs are made up.
 */
import { randomBytes } from 'node:crypto';
import { createAuthLogin } from '@hookline/db';
import { createTestDatabase, type TestDatabase } from '@hookline/db/testing';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadAuthConfig } from './auth-config';
import { assertLimitedLogin } from './auth-database-check';
import { type Auth, authDatabase, createAuth, sessionUser } from './auth-server';

const BASE = 'http://127.0.0.1:3001';

interface Persona {
  id: number;
  email: string;
  verified: boolean;
}

const PEOPLE = {
  allowed: { id: 2000001, email: 'allowed@example.test', verified: true },
  second: { id: 2000002, email: 'second@example.test', verified: true },
  /** Listed, and with the same email as `allowed`. */
  sameEmail: { id: 2000003, email: 'allowed@example.test', verified: true },
  unverified: { id: 2000004, email: 'unverified@example.test', verified: false },
  unlisted: { id: 2999999, email: 'unlisted@example.test', verified: true },
} satisfies Record<string, Persona>;

const ALLOWED = ['2000001', '2000002', '2000003', '2000004'];

let database: TestDatabase;
let owner: pg.Client;
let pool: pg.Pool;
let auth: Auth;
const login = `test_flow_${randomBytes(6).toString('hex')}`;
const loginUrl = () => {
  const url = new URL(database.url);
  url.username = login;
  url.password = password;
  return url.toString();
};
const password = randomBytes(24).toString('hex');
const logged = vi.fn();

const config = (allowed = ALLOWED) =>
  loadAuthConfig({
    AUTH_DATABASE_URL: 'postgres://unused',
    BETTER_AUTH_SECRET: 'test-secret-0123456789abcdef-0123456789',
    BETTER_AUTH_URL: BASE,
    GITHUB_CLIENT_ID: 'test-client',
    GITHUB_CLIENT_SECRET: 'test-client-secret',
    ALLOWED_GITHUB_IDS: allowed.join(','),
  });

/** GitHub, where the sign-in code names the person. */
function fakeGitHub(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const personOf = (name: string) => PEOPLE[name as keyof typeof PEOPLE];

  if (url.href === 'https://github.com/login/oauth/access_token') {
    return request.text().then((body) =>
      Response.json({
        access_token: `token-${new URLSearchParams(body).get('code') ?? ''}`,
        token_type: 'bearer',
        scope: 'read:user,user:email',
      }),
    );
  }
  const person = personOf((request.headers.get('authorization') ?? '').split('token-')[1] ?? '');
  if (url.href === 'https://api.github.com/user') {
    const { id, email } = person;
    return Promise.resolve(Response.json({ id, login: `u${String(id)}`, name: 'N', email }));
  }
  if (url.href === 'https://api.github.com/user/emails') {
    const { email, verified } = person;
    return Promise.resolve(Response.json([{ email, verified, primary: true }]));
  }
  return Promise.reject(new Error(`Unexpected request to ${url.href}`));
}

beforeAll(async () => {
  database = await createTestDatabase();
  await createAuthLogin(database.url, { name: login, password });
  owner = new pg.Client({ connectionString: database.url });
  await owner.connect();
  pool = new pg.Pool({ connectionString: loginUrl(), max: 3 });
  auth = createAuth({ config: config(), db: authDatabase(pool), secureCookies: true });
  vi.stubGlobal('fetch', fakeGitHub);
  vi.spyOn(console, 'error').mockImplementation(logged);
});

afterAll(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await pool.end();
  await owner.query(`DROP ROLE ${login}`);
  await owner.end();
  await database.drop();
});

beforeEach(async () => {
  await owner.query('DELETE FROM auth.users');
  await owner.query('DELETE FROM auth.verifications');
});

const cookieHeader = (headers: Headers) =>
  headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0] ?? '')
    .join('; ');

/** The whole round trip: ask for GitHub's address, then come back from it. */
async function signIn(name: keyof typeof PEOPLE) {
  const started = await auth.api.signInSocial({
    body: { provider: 'github', callbackURL: '/', errorCallbackURL: '/login' },
    returnHeaders: true,
  });
  const state = new URL(started.response.url ?? '').searchParams.get('state') ?? '';
  const response = await auth.handler(
    new Request(`${BASE}/api/auth/callback/github?code=${name}&state=${state}`, {
      headers: { cookie: cookieHeader(started.headers) },
    }),
  );
  const session = response.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith('__Secure-hookline.session_token='));
  return {
    location: response.headers.get('location') ?? '',
    setCookie: session,
    headers: new Headers({ cookie: session?.split(';')[0] ?? '' }),
  };
}

const userOf = (headers: Headers, allowed = ALLOWED) =>
  sessionUser(
    auth,
    authDatabase(pool),
    { allowedGithubIds: new Set(allowed), devLogin: false },
    headers,
  );

async function rows() {
  const count = async (table: string) =>
    (await owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM auth.${table}`)).rows[0]?.n;
  return {
    users: await count('users'),
    accounts: await count('accounts'),
    sessions: await count('sessions'),
  };
}

const NOTHING = { users: 0, accounts: 0, sessions: 0 };

describe('signing in with GitHub', () => {
  it('lets a listed account with a verified email in', async () => {
    const result = await signIn('allowed');

    expect(result.location).toBe('/');
    expect(await userOf(result.headers)).toEqual({ userId: expect.any(String) as unknown });
    expect(await rows()).toEqual({ users: 1, accounts: 1, sessions: 1 });
    const { rows: accounts } = await owner.query('SELECT account_id FROM auth.accounts');
    expect(accounts).toEqual([{ account_id: String(PEOPLE.allowed.id) }]);
  });

  it.each(['unlisted', 'unverified'] as const)(
    'refuses the %s account and writes no user, account or session',
    async (name) => {
      const result = await signIn(name);

      expect(result.location).toContain('/login?error=');
      expect(result.setCookie).toBeUndefined();
      expect(await rows()).toEqual(NOTHING);
    },
  );

  it('does not join a second GitHub account to a user by email', async () => {
    await signIn('allowed');
    const before = await rows();

    const result = await signIn('sameEmail');

    expect(result.location).toContain('error=account_not_linked');
    expect(result.setCookie).toBeUndefined();
    expect(await rows()).toEqual(before);
  });

  it("keeps none of GitHub's tokens, at the first sign-in or a later one", async () => {
    const tokens = () =>
      owner.query(
        `SELECT access_token, refresh_token, id_token, access_token_expires_at,
                refresh_token_expires_at FROM auth.accounts`,
      );
    const none = [
      {
        access_token: null,
        refresh_token: null,
        id_token: null,
        access_token_expires_at: null,
        refresh_token_expires_at: null,
      },
    ];

    await signIn('allowed');
    expect((await tokens()).rows).toEqual(none);

    expect((await signIn('allowed')).location).toBe('/');
    expect((await tokens()).rows).toEqual(none);
    expect(await rows()).toEqual({ users: 1, accounts: 1, sessions: 2 });
  });

  it('refuses a callback whose state it did not make', async () => {
    const response = await auth.handler(
      new Request(`${BASE}/api/auth/callback/github?code=allowed&state=made-up`),
    );

    expect(response.headers.get('location')).toContain(`${BASE}/login`);
    expect(await rows()).toEqual(NOTHING);
  });

  it('logs no email or token', async () => {
    await signIn('allowed');
    await signIn('sameEmail');
    await signIn('unlisted');

    const text = JSON.stringify(logged.mock.calls);
    expect(text).not.toContain('@example.test');
    expect(text).not.toContain('token-');
  });
});

/**
 * A dashboard under a domain that holds other sites must not share its cookies with
 * them: a cookie with a Domain attribute is sent to every one of them. So every cookie
 * must be host-only, with no Domain at all.
 */
describe('cookies under a shared parent domain', () => {
  const HOST = 'https://hookline.example.com';

  it('are host-only at every step of signing in and out', async () => {
    const live = createAuth({
      config: loadAuthConfig({
        AUTH_DATABASE_URL: 'postgres://unused',
        BETTER_AUTH_SECRET: 'test-secret-0123456789abcdef-0123456789',
        BETTER_AUTH_URL: HOST,
        GITHUB_CLIENT_ID: 'test-client',
        GITHUB_CLIENT_SECRET: 'test-client-secret',
        ALLOWED_GITHUB_IDS: ALLOWED.join(','),
      }),
      db: authDatabase(pool),
      secureCookies: true,
    });
    const set: string[] = [];
    const comeBack = async (name: string) => {
      const started = await live.api.signInSocial({
        body: { provider: 'github', callbackURL: '/', errorCallbackURL: '/login' },
        returnHeaders: true,
      });
      set.push(...started.headers.getSetCookie());
      const state = new URL(started.response.url ?? '').searchParams.get('state') ?? '';
      const response = await live.handler(
        new Request(`${HOST}/api/auth/callback/github?code=${name}&state=${state}`, {
          headers: { cookie: cookieHeader(started.headers) },
        }),
      );
      set.push(...response.headers.getSetCookie());
      return response;
    };

    // A refused sign-in sets and clears cookies too.
    await comeBack('unlisted');
    const accepted = await comeBack('allowed');
    const session = accepted.headers
      .getSetCookie()
      .find((cookie) => cookie.startsWith('__Secure-hookline.session_token='));
    expect(session).toBeDefined();
    const out = await live.api.signOut({
      headers: new Headers({ cookie: session?.split(';')[0] ?? '', origin: HOST }),
      returnHeaders: true,
    });
    set.push(...out.headers.getSetCookie());

    // Guards the check itself: it must have seen the cookies of all three steps.
    expect(set.length).toBeGreaterThanOrEqual(4);
    for (const cookie of set) {
      expect(cookie.split('=')[0]).toMatch(/^__(Secure|Host)-/);
      expect(cookie).not.toMatch(/;\s*domain\s*=/i);
    }
  });
});

describe('a session', () => {
  it('is a Secure, HttpOnly cookie that lasts 24 hours', async () => {
    const { setCookie } = await signIn('allowed');

    expect(setCookie).toMatch(/; Max-Age=86400(;|$)/i);
    expect(setCookie).toMatch(/; HttpOnly/i);
    expect(setCookie).toMatch(/; Secure/i);
    expect(setCookie).toMatch(/; SameSite=Lax/i);
  });

  it('is not extended by use', async () => {
    const { headers } = await signIn('allowed');
    await owner.query(`UPDATE auth.sessions SET expires_at = now() + interval '1 hour'`);
    const expiry = () => owner.query('SELECT expires_at FROM auth.sessions');
    const before = (await expiry()).rows;

    expect(await userOf(headers)).toBeDefined();

    expect((await expiry()).rows).toEqual(before);
  });

  it('stops at its expiry', async () => {
    const { headers } = await signIn('allowed');

    await owner.query(`UPDATE auth.sessions SET expires_at = now() - interval '1 second'`);

    expect(await userOf(headers)).toBeUndefined();
  });

  it('stops as soon as the account leaves the allow list', async () => {
    const { headers } = await signIn('allowed');

    expect(await userOf(headers, ['2000002'])).toBeUndefined();
  });

  it('cannot be made up', async () => {
    await signIn('allowed');
    const { rows: sessions } = await owner.query<{ token: string }>(
      'SELECT token FROM auth.sessions',
    );

    // Even the real token, without the signature that the cookie carries.
    for (const value of ['made-up', sessions[0]?.token ?? '']) {
      const headers = new Headers({ cookie: `__Secure-hookline.session_token=${value}` });
      expect(await userOf(headers)).toBeUndefined();
    }
  });

  it('is ended by signing out, so a copy of the cookie stops working', async () => {
    const { headers } = await signIn('allowed');

    await auth.api.signOut({ headers });

    expect(await userOf(headers)).toBeUndefined();
    expect((await rows()).sessions).toBe(0);
  });
});

describe("the dashboard's database login", () => {
  it('passes the check at startup', async () => {
    await expect(assertLimitedLogin(pool)).resolves.toBeUndefined();
  });

  it('would not pass if it were the login that runs migrations', async () => {
    const wrong = new pg.Pool({ connectionString: database.url, max: 1 });
    try {
      await expect(assertLimitedLogin(wrong)).rejects.toThrow('more than the auth tables');
    } finally {
      await wrong.end();
    }
  });

  it('would not pass with access to one other table', async () => {
    await owner.query(`GRANT SELECT ON public.events TO ${login}`);
    try {
      await expect(assertLimitedLogin(pool)).rejects.toThrow('more than the auth tables');
    } finally {
      await owner.query(`REVOKE SELECT ON public.events FROM ${login}`);
    }
  });
});

describe('the sign-in settings', () => {
  const load = (change: Record<string, string>) => () =>
    loadAuthConfig({
      AUTH_DATABASE_URL: 'postgres://unused',
      BETTER_AUTH_SECRET: 's'.repeat(32),
      BETTER_AUTH_URL: BASE,
      GITHUB_CLIENT_ID: 'id',
      GITHUB_CLIENT_SECRET: 'private-value',
      ALLOWED_GITHUB_IDS: '1, 2',
      ...change,
    });

  it('reads the allow list', () => {
    expect([...load({})().allowedGithubIds]).toEqual(['1', '2']);
  });

  it.each([
    ['AUTH_DATABASE_URL', ''],
    ['GITHUB_CLIENT_ID', ''],
    ['GITHUB_CLIENT_SECRET', ''],
    ['BETTER_AUTH_SECRET', 's'.repeat(31)],
    ['BETTER_AUTH_URL', 'http://example.com'],
    ['BETTER_AUTH_URL', 'https://example.com/path'],
    ['ALLOWED_GITHUB_IDS', ''],
    ['ALLOWED_GITHUB_IDS', 'a-username'],
    ['ALLOWED_GITHUB_IDS', '1,0'],
  ])('refuses a bad %s without printing any value', (name, value) => {
    expect(load({ [name]: value })).toThrow(name);
    expect(load({ [name]: value })).not.toThrow(/private-value|a-username/);
  });
});
