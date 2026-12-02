/**
 * Better Auth, set up so that only listed GitHub accounts get in. Its defaults are not
 * enough: they accept an unverified email and link a second GitHub account to a user
 * with the same email. Every setting below that differs from a default is tested in
 * auth-flow.test.ts.
 *
 * Nothing here uses Next.js, so that the tests can run the real thing.
 */
import { drizzleAdapter } from '@better-auth/drizzle-adapter';
import * as schema from '@hookline/db/auth';
import { LOCAL_DEV_USER } from '@hookline/shared/local-only';
import { type BetterAuthPlugin, betterAuth } from 'better-auth';
import { github } from 'better-auth/social-providers';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import type { AuthConfig } from './auth-config';
import { isLocalDevAccounts, localDevLogin } from './local-dev-login';

export const SESSION_SECONDS = 24 * 60 * 60;
export const COOKIE_PREFIX = 'hookline';

const NO_TOKENS = {
  accessToken: null,
  refreshToken: null,
  idToken: null,
  accessTokenExpiresAt: null,
  refreshTokenExpiresAt: null,
};

export const authDatabase = (pool: pg.Pool) =>
  drizzle({ client: pool, schema, casing: 'snake_case' });

export type AuthDatabase = ReturnType<typeof authDatabase>;

export function createAuth({
  config,
  db,
  secureCookies,
  plugins = [],
}: {
  config: AuthConfig;
  db: AuthDatabase;
  secureCookies: boolean;
  plugins?: BetterAuthPlugin[];
}) {
  const credentials = {
    clientId: config.githubClientId,
    clientSecret: config.githubClientSecret,
  };
  const provider = github(credentials);

  return betterAuth({
    baseURL: config.baseUrl,
    secret: config.secret,
    database: drizzleAdapter(db, { provider: 'pg', schema, usePlural: true }),
    socialProviders: config.githubEnabled
      ? {
          github: {
            ...credentials,
            /**
             * The gate. It runs on every sign-in, before Better Auth reads or writes a
             * user, so a refused account leaves nothing behind. Hooks on the database
             * come too late for that.
             */
            getUserInfo: async (token) => {
              const info = await provider.getUserInfo(token);
              if (!info) return null;
              const { id } = info.data as { id?: unknown };
              if (!config.allowedGithubIds.has(String(id))) return null;
              if (!info.user.emailVerified) return null;
              return info;
            },
          },
        }
      : {},
    account: {
      // A user is one GitHub account. A shared email does not join two of them.
      accountLinking: { disableImplicitLinking: true },
      // GitHub's tokens are used once, to sign in, and never kept. Should a new
      // version store one anyway, it is encrypted.
      updateAccountOnSignIn: false,
      encryptOAuthTokens: true,
    },
    databaseHooks: {
      account: {
        create: { before: (account) => Promise.resolve({ data: { ...account, ...NO_TOKENS } }) },
        update: { before: (account) => Promise.resolve({ data: { ...account, ...NO_TOKENS } }) },
      },
    },
    session: {
      // A session ends 24 hours after sign-in, however much it is used. With the
      // default update age of one day, nothing would extend it anyway: turning refresh
      // off keeps that true if either number changes.
      expiresIn: SESSION_SECONDS,
      disableSessionRefresh: true,
      // Every check reads the database.
      cookieCache: { enabled: false },
    },
    advanced: {
      cookiePrefix: COOKIE_PREFIX,
      useSecureCookies: secureCookies,
      // Postgres makes the IDs.
      database: { generateId: false },
    },
    // A failed sign-in goes to the login page, which shows its own text.
    onAPIError: { errorURL: `${config.baseUrl}/login` },
    telemetry: { enabled: false },
    logger: {
      // The message only: the details can hold an email, a token or query parameters.
      log: (level, message) => {
        console.error(`auth: ${level}: ${message}`);
      },
    },
    // First, so that a plugin that must come last stays last.
    plugins: [...(config.devLogin ? [localDevLogin(config)] : []), ...plugins],
  });
}

export type Auth = ReturnType<typeof createAuth>;

export interface SignedInUser {
  userId: string;
  /** Set when this is the local development sign-in. */
  localDev?: true;
}

/**
 * The user of the request's session, if they may still use the dashboard. Better Auth
 * does not look at the allow list again after sign-in, so this does, on every call.
 *
 * The one exception to the allow list needs all of: the local development sign-in on,
 * the session of its fixed user, and exactly that user's own account.
 */
export async function sessionUser(
  auth: Auth,
  db: AuthDatabase,
  config: Pick<AuthConfig, 'allowedGithubIds' | 'devLogin'>,
  headers: Headers,
): Promise<SignedInUser | undefined> {
  const session = await auth.api.getSession({ headers });
  if (!session) return undefined;
  const userId = session.user.id;
  const accounts = await db
    .select({ providerId: schema.accounts.providerId, accountId: schema.accounts.accountId })
    .from(schema.accounts)
    .where(eq(schema.accounts.userId, userId));
  if (userId === LOCAL_DEV_USER.id) {
    return config.devLogin && isLocalDevAccounts(accounts) ? { userId, localDev: true } : undefined;
  }
  const github = accounts.filter(({ providerId }) => providerId === 'github');
  const allowed =
    github.length > 0 && github.every(({ accountId }) => config.allowedGithubIds.has(accountId));
  return allowed ? { userId } : undefined;
}
