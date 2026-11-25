/**
 * The session checks. Neither a layout nor the proxy protects a page or a Server
 * Action: each page and each action must call requireSession itself.
 */
import 'server-only';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { loadDashboardConfig } from './dashboard-config';
import { sessionCookieName, sessionCookieOptions, usesSecureCookies } from './session-cookie';
import { createSessionToken, isCorrectPassword, isValidSessionToken } from './session-token';

const secure = () => usesSecureCookies(process.env.NODE_ENV);

export async function hasSession(): Promise<boolean> {
  const token = (await cookies()).get(sessionCookieName(secure()))?.value;
  return isValidSessionToken(token, loadDashboardConfig(process.env).sessionSecret);
}

export async function requireSession(): Promise<void> {
  if (!(await hasSession())) redirect('/login');
}

/** Returns false for a wrong password, and then starts no session. */
export async function signIn(password: string): Promise<boolean> {
  const config = loadDashboardConfig(process.env);
  if (!isCorrectPassword(password, config.password)) return false;
  (await cookies()).set(
    sessionCookieName(secure()),
    createSessionToken(config.sessionSecret),
    sessionCookieOptions(secure()),
  );
  return true;
}

export async function signOut(): Promise<void> {
  // An expiring cookie with the same attributes: a __Host- cookie needs them.
  (await cookies()).set(sessionCookieName(secure()), '', sessionCookieOptions(secure(), 0));
}
