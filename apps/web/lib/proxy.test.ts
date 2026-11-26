import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { proxy } from '../proxy';

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'production');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const send = (path: string, init: { method?: string; session?: string } = {}) =>
  proxy(
    new NextRequest(`http://localhost:3001${path}`, {
      method: init.method ?? 'GET',
      headers: init.session ? { cookie: `${init.session}=anything` } : {},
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

  it('lets the login page and the callback from GitHub through', () => {
    expect(send('/login').headers.get('location')).toBeNull();
    expect(send('/api/auth/callback/github?code=c').headers.get('location')).toBeNull();
    expect(send('/api/auth/sign-out').status).toBe(307);
  });

  // The pages check the session itself, so a made-up cookie gets no further than this.
  it.each(['__Secure-hookline.session_token', 'hookline.session_token'])(
    'lets through a visitor who has a %s cookie, without judging it',
    (cookie) => {
      expect(send('/', { session: cookie }).headers.get('location')).toBeNull();
    },
  );

  it('allows a form to lead to GitHub, and nowhere else outside', () => {
    expect(send('/login').headers.get('content-security-policy')).toContain(
      "form-action 'self' https://github.com;",
    );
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
