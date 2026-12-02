/**
 * The session checks. Neither a layout nor the proxy protects a page or a Server
 * Action: each page and each action must call requireSession itself.
 */
import 'server-only';
import { createRateLimiter } from '@hookline/limits';
import { APIError } from 'better-auth/api';
import { nextCookies } from 'better-auth/next-js';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import pg from 'pg';
import { cache } from 'react';
import { loadAuthConfig } from './auth-config';
import { authDatabase, createAuth, type SignedInUser, sessionUser } from './auth-server';
import { type LocalDevApi, localDevRefusal } from './local-dev-login';
import { usesSecureCookies } from './secure-cookies';
import { checkSignInLimit, type SignInStep } from './sign-in-limit';

function connect() {
  const config = loadAuthConfig(process.env);
  const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 5 });
  // Without a listener, an error on an idle connection ends the process.
  pool.on('error', () => {
    console.error('auth: an idle database connection failed');
  });
  const db = authDatabase(pool);
  const auth = createAuth({
    config,
    db,
    secureCookies: usesSecureCookies(process.env.NODE_ENV),
    // Last: it hands the cookies that Better Auth sets to Next.js.
    plugins: [nextCookies()],
  });
  let lastErrorLog = 0;
  const limiter = createRateLimiter({
    redisUrl: config.redisUrl,
    prefix: config.redisPrefix,
    onError: (error) => {
      if (Date.now() - lastErrorLog < 10_000) return;
      lastErrorLog = Date.now();
      console.warn(`auth: Redis is not available, so limits are per process: ${error.name}`);
    },
  });
  return { config, db, auth, limiter };
}

// Kept on globalThis, so that reloading under `next dev` does not open more pools.
const store = globalThis as { hooklineAuth?: ReturnType<typeof connect> };
const connection = () => (store.hooklineAuth ??= connect());

export const getAuth = () => connection().auth;

/** Read once per request. */
export const currentUser = cache(async (): Promise<SignedInUser | undefined> => {
  const { auth, db, config } = connection();
  return sessionUser(auth, db, config, await headers());
});

export async function requireSession(): Promise<SignedInUser> {
  return (await currentUser()) ?? redirect('/login');
}

/** Counts one sign-in step against its limit. */
export async function signInAllowance(step: SignInStep, forwardedFor: string | null) {
  const { limiter, config } = connection();
  return checkSignInLimit(limiter, step, forwardedFor, config.trustedProxyHops);
}

/** GitHub's return, within its limit. */
export async function handleSignInCallback(request: Request): Promise<Response> {
  const room = await signInAllowance('callback', request.headers.get('x-forwarded-for'));
  if (!room.allowed) {
    return new Response('Too many sign-in attempts. Wait a minute and try again.', {
      status: 429,
      headers: { 'retry-after': String(Math.max(1, room.retryAfterSeconds)) },
    });
  }
  return getAuth().handler(request);
}

/** Where to send the browser to sign in. Sets the cookie that the callback checks. */
export async function startSignIn(): Promise<string> {
  const { url } = await getAuth().api.signInSocial({
    // Fixed paths, so that no parameter can redirect to another site.
    body: { provider: 'github', callbackURL: '/', errorCallbackURL: '/login' },
    headers: await headers(),
  });
  if (!url) throw new Error('No sign-in address');
  return url;
}

/** Which ways of signing in the login page offers. */
export function signInMethods() {
  const { githubEnabled, devLogin } = connection().config;
  return { github: githubEnabled, localDev: devLogin };
}

/** The local development sign-in. False if this request may not use it. */
export async function startLocalDevSession(): Promise<boolean> {
  const { auth, config } = connection();
  const requestHeaders = await headers();
  const problem = localDevRefusal(config, requestHeaders);
  if (problem !== null) {
    console.warn(`auth: local development sign-in refused: ${problem}`);
    return false;
  }
  try {
    // nextCookies hands the session cookie to Next.js.
    await (auth.api as unknown as LocalDevApi).signInLocalDev({
      headers: requestHeaders,
      returnHeaders: true,
    });
    return true;
  } catch (error) {
    // The plugin logs why it refused. Anything else keeps its message to itself.
    if (!(error instanceof APIError)) {
      console.error('auth: local development sign-in failed');
    }
    return false;
  }
}

/** Ends the session in the database, so that a copy of its cookie stops working. */
export async function signOut(): Promise<void> {
  await getAuth().api.signOut({ headers: await headers() });
}
