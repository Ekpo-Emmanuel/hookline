import { getSessionCookie } from 'better-auth/cookies';
import { type NextRequest, NextResponse } from 'next/server';
import { contentSecurityPolicy, SECURITY_HEADERS } from './lib/security-headers';

const LOGIN_PATH = '/login';
/** Where GitHub sends the browser back, before there is a session. */
const PUBLIC_PATHS = new Set([LOGIN_PATH, '/api/auth/callback/github']);

/**
 * Sets the security headers, and sends visitors without a session to the login page.
 * It only looks for a session cookie, whatever it holds. The redirect is a
 * convenience, not the protection: see lib/auth.ts.
 */
export function proxy(request: NextRequest): NextResponse {
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const policy = contentSecurityPolicy({
    nonce,
    development: process.env.NODE_ENV === 'development',
  });

  const response = needsLogin(request)
    ? NextResponse.redirect(new URL(LOGIN_PATH, request.url))
    : NextResponse.next({ request: { headers: withNonce(request.headers, nonce, policy) } });

  response.headers.set('Content-Security-Policy', policy);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.headers.set(name, value);
  return response;
}

function needsLogin(request: NextRequest): boolean {
  // Other methods go through: redirecting a Server Action would post it to the login
  // page. Actions check the session themselves.
  if (request.method !== 'GET' && request.method !== 'HEAD') return false;
  if (PUBLIC_PATHS.has(request.nextUrl.pathname)) return false;
  return !getSessionCookie(request, { cookiePrefix: 'hookline' });
}

function withNonce(headers: Headers, nonce: string, policy: string): Headers {
  const forwarded = new Headers(headers);
  forwarded.set('x-nonce', nonce);
  forwarded.set('Content-Security-Policy', policy);
  return forwarded;
}

export const config = {
  // Every route, prefetches included. Only the build's static files are left out.
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
