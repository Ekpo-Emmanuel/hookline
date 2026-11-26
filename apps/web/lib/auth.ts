/**
 * The session checks. Neither a layout nor the proxy protects a page or a Server
 * Action: each page and each action must call requireSession itself.
 */
import 'server-only';
import { nextCookies } from 'better-auth/next-js';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import pg from 'pg';
import { cache } from 'react';
import { loadAuthConfig } from './auth-config';
import { authDatabase, createAuth, type SignedInUser, sessionUser } from './auth-server';
import { usesSecureCookies } from './secure-cookies';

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
  return { config, db, auth };
}

// Kept on globalThis, so that reloading under `next dev` does not open more pools.
const store = globalThis as { hooklineAuth?: ReturnType<typeof connect> };
const connection = () => (store.hooklineAuth ??= connect());

export const getAuth = () => connection().auth;

/** Read once per request. */
export const currentUser = cache(async (): Promise<SignedInUser | undefined> => {
  const { auth, db, config } = connection();
  return sessionUser(auth, db, config.allowedGithubIds, await headers());
});

export async function requireSession(): Promise<SignedInUser> {
  return (await currentUser()) ?? redirect('/login');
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

/** Ends the session in the database, so that a copy of its cookie stops working. */
export async function signOut(): Promise<void> {
  await getAuth().api.signOut({ headers: await headers() });
}
