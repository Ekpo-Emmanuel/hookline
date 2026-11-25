/**
 * The session checks with Next.js's request APIs replaced. They run in a real server
 * only in manual checks so far.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hasSession, requireSession, signIn, signOut } from './auth';

interface Stored {
  value: string;
  options: Record<string, unknown>;
}

const jar = new Map<string, Stored>();

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => jar.get(name),
      set: (name: string, value: string, options: Record<string, unknown>) => {
        jar.set(name, { value, options });
      },
    }),
}));
vi.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));

const PASSWORD = 'a-long-test-password';
const COOKIE = '__Host-hookline_session';

beforeEach(() => {
  jar.clear();
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('DASHBOARD_PASSWORD', PASSWORD);
  vi.stubEnv('DASHBOARD_SESSION_SECRET', 'test-session-secret-0123456789abcdef');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the session checks', () => {
  it('send a visitor without a session to the login page', async () => {
    await expect(requireSession()).rejects.toThrow('redirect:/login');
  });

  it('do not accept a made-up cookie', async () => {
    jar.set(COOKIE, { value: 'v1.9999999999.forged', options: {} });

    await expect(requireSession()).rejects.toThrow('redirect:/login');
  });

  it('start no session for a wrong password', async () => {
    expect(await signIn('wrong-password-entirely')).toBe(false);

    expect(jar.size).toBe(0);
  });

  it('start a session in a locked-down cookie for the right password', async () => {
    expect(await signIn(PASSWORD)).toBe(true);

    expect(jar.get(COOKIE)?.options).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
      path: '/',
      maxAge: 43_200,
    });
    await expect(requireSession()).resolves.toBeUndefined();
  });

  it('use a cookie without Secure or the __Host- prefix under next dev only', async () => {
    vi.stubEnv('NODE_ENV', 'development');

    await signIn(PASSWORD);

    expect(jar.get('hookline_session')?.options).toMatchObject({ secure: false, httpOnly: true });
  });

  it('end the session on sign out, with attributes a __Host- cookie accepts', async () => {
    await signIn(PASSWORD);

    await signOut();

    expect(jar.get(COOKIE)).toMatchObject({
      value: '',
      options: { maxAge: 0, secure: true, path: '/' },
    });
    expect(await hasSession()).toBe(false);
  });
});
