/**
 * The local development sign-in: a session, without a password, for the one seeded
 * user. It takes no input, and nothing here creates a user or an account.
 *
 * It is a Better Auth endpoint so that the session and its cookie are made as for any
 * sign-in. No route file serves it over HTTP: only a Server Action calls it.
 */
import { LOCAL_DEV_USER } from '@hookline/shared/local-only';
import type { BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthEndpoint } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import type { AuthConfig } from './auth-config';
import { localDevRequestProblem } from './local-dev-request';

/** Why this request gets no local development session, or null if it may have one. */
export function localDevRefusal(
  config: Pick<AuthConfig, 'devLogin' | 'baseUrl'>,
  headers: Headers,
): string | null {
  if (!config.devLogin) return 'off';
  return localDevRequestProblem(headers, config.baseUrl);
}

/** Whether these are exactly the accounts of the seeded user: its own, and no other. */
export function isLocalDevAccounts(
  accounts: readonly { providerId: string; accountId: string }[],
): boolean {
  const [only] = accounts;
  return (
    accounts.length === 1 &&
    only?.providerId === LOCAL_DEV_USER.providerId &&
    only.accountId === LOCAL_DEV_USER.accountId
  );
}

const refuse = (reason: string) => {
  // A header's name or a fixed word, never a value from the request.
  console.warn(`auth: local development sign-in refused: ${reason}`);
  return new APIError('FORBIDDEN', { message: 'Local development sign-in refused' });
};

export function localDevLogin(config: Pick<AuthConfig, 'devLogin' | 'baseUrl'>) {
  return {
    id: 'local-dev-login',
    endpoints: {
      signInLocalDev: createAuthEndpoint('/local-dev/sign-in', { method: 'POST' }, async (ctx) => {
        const problem = localDevRefusal(config, new Headers(ctx.headers));
        if (problem !== null) throw refuse(problem);
        const user = await ctx.context.internalAdapter.findUserById(LOCAL_DEV_USER.id);
        if (!user) throw refuse('the seeded user is missing: run pnpm db:seed-dev-user');
        const accounts = await ctx.context.internalAdapter.findAccounts(user.id);
        if (!isLocalDevAccounts(accounts)) throw refuse('the seeded user has other accounts');
        const session = await ctx.context.internalAdapter.createSession(user.id);
        await setSessionCookie(ctx, { session, user });
        return ctx.json({ signedIn: true });
      }),
    },
  } satisfies BetterAuthPlugin;
}

/**
 * The action's side: its own copy of the request check, then the plugin's call. False if
 * this request may not sign in. The plugin checks again, so the two copies are tested
 * apart: a fake plugin shows that this one refuses before the plugin is reached.
 */
export async function signInLocalDevWith(
  api: Partial<LocalDevApi>,
  config: Pick<AuthConfig, 'devLogin' | 'baseUrl'>,
  headers: Headers,
): Promise<boolean> {
  const problem = localDevRefusal(config, headers);
  if (problem !== null) {
    console.warn(`auth: local development sign-in refused: ${problem}`);
    return false;
  }
  try {
    // nextCookies hands the session cookie to Next.js.
    await api.signInLocalDev?.({ headers, returnHeaders: true });
    return api.signInLocalDev !== undefined;
  } catch (error) {
    // The plugin logs why it refused. Anything else keeps its message to itself.
    if (!(error instanceof APIError)) {
      console.error('auth: local development sign-in failed');
    }
    return false;
  }
}

/** The plugin's call. Better Auth cannot type an endpoint that is only sometimes there. */
export interface LocalDevApi {
  signInLocalDev(input: { headers: Headers; returnHeaders: true }): Promise<{ headers: Headers }>;
}
