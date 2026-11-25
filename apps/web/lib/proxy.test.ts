import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { proxy } from '../proxy';
import { createSessionToken } from './session-token';

const SECRET = 'test-session-secret-0123456789abcdef';

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('DASHBOARD_PASSWORD', 'a-long-test-password');
  vi.stubEnv('DASHBOARD_SESSION_SECRET', SECRET);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const send = (path: string, init: { method?: string; session?: string } = {}) =>
  proxy(
    new NextRequest(`http://localhost:3001${path}`, {
      method: init.method ?? 'GET',
      headers: init.session ? { cookie: `__Host-hookline_session=${init.session}` } : {},
    }),
  );

const nonceOf = (policy: string | null) => /'nonce-([^']+)'/.exec(policy ?? '')?.[1];

describe('the proxy', () => {
  it.each(['/', '/anything', '/login/x'])(
    'sends %s to the login page without a session',
    (path) => {
      const response = send(path);

      expect(response.status).toBe(307);
      expect(response.headers.get('location')).toBe('http://localhost:3001/login');
    },
  );

  it('lets the login page and a signed-in visitor through', () => {
    expect(send('/login').headers.get('location')).toBeNull();
    expect(send('/', { session: createSessionToken(SECRET) }).headers.get('location')).toBeNull();
  });

  it('sends a visitor with a bad session cookie to the login page', () => {
    const forged = createSessionToken(`${SECRET}-other`);

    expect(send('/', { session: forged }).status).toBe(307);
  });

  it('does not redirect a POST, which the action itself has to check', () => {
    expect(send('/', { method: 'POST' }).headers.get('location')).toBeNull();
  });

  it.each(['/', '/login'])('sets the security headers on %s', (path) => {
    const { headers } = send(path);

    expect(headers.get('referrer-policy')).toBe('same-origin');
    expect(headers.get('x-frame-options')).toBe('DENY');
    expect(headers.get('x-content-type-options')).toBe('nosniff');
    expect(headers.get('cache-control')).toBe('no-store');
    expect(headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  });

  it('allows scripts by a new nonce each time, with no eval or inline fallback', () => {
    const first = send('/login').headers.get('content-security-policy');
    const second = send('/login').headers.get('content-security-policy');
    const scripts = first?.split('; ').find((part) => part.startsWith('script-src '));

    expect(scripts).toBe(`script-src 'self' 'nonce-${nonceOf(first) ?? ''}' 'strict-dynamic'`);
    expect(first).toContain(`style-src 'self' 'nonce-${nonceOf(first) ?? ''}'`);
    expect(nonceOf(first)).not.toBe(nonceOf(second));
  });

  it('passes the same policy to the renderer, which reads the nonce from it', () => {
    const { headers } = send('/login');
    const policy = headers.get('content-security-policy');

    // How NextResponse.next() records a replaced request header.
    expect(headers.get('x-middleware-request-content-security-policy')).toBe(policy);
    expect(headers.get('x-middleware-request-x-nonce')).toBe(nonceOf(policy));
  });

  it('allows eval under next dev only', () => {
    vi.stubEnv('NODE_ENV', 'development');

    expect(send('/login').headers.get('content-security-policy')).toContain("'unsafe-eval'");
  });
});
