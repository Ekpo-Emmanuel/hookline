/** Which user and workspace the tokens name, and what is sent without a session. */
import { generateKeyPairSync } from 'node:crypto';
import { verifyDashboardToken } from '@hookline/shared/dashboard-token';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiAccess } from './api-access';

const session = { valid: true };
const USER = '0199b0a0-1111-7222-8333-944455556666';
const WORKSPACE = '0199b0a0-aaaa-7222-8333-944455556666';

vi.mock('server-only', () => ({}));
vi.mock('./auth', () => ({
  requireSession: () =>
    session.valid ? Promise.resolve({ userId: USER }) : Promise.reject(new Error('redirect')),
}));

const keys = generateKeyPairSync('ed25519');
const fetched = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

beforeEach(() => {
  session.valid = true;
  fetched.mockReset();
  fetched.mockImplementation(() => Promise.resolve(Response.json({ workspaceId: WORKSPACE })));
  vi.stubGlobal('fetch', fetched);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.stubEnv('HOOKLINE_API_URL', 'http://127.0.0.1:3000');
  vi.stubEnv(
    'DASHBOARD_TOKEN_PRIVATE_KEY',
    keys.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const bearerOf = (init: RequestInit | undefined) =>
  new Headers(init?.headers).get('authorization')?.replace('Bearer ', '') ?? '';

describe('access to the API', () => {
  it("asks for the user's workspace, then names both in a new token", async () => {
    const access = await apiAccess();

    const [url, init] = fetched.mock.calls[0] ?? [];
    expect(url).toBe('http://127.0.0.1:3000/dashboard/workspace');
    expect(await verifyDashboardToken(keys.publicKey, 'onboarding', bearerOf(init))).toEqual({
      purpose: 'onboarding',
      userId: USER,
    });
    if (!access.ok) throw new Error(access.problem);
    expect(await verifyDashboardToken(keys.publicKey, 'management', access.config.token)).toEqual({
      purpose: 'management',
      userId: USER,
      workspaceId: WORKSPACE,
    });
  });

  it('sends nothing without a session', async () => {
    session.valid = false;

    await expect(apiAccess()).rejects.toThrow('redirect');
    expect(fetched).not.toHaveBeenCalled();
  });

  it('gives no token if the API refuses the user', async () => {
    fetched.mockImplementation(() => Promise.resolve(Response.json({}, { status: 401 })));

    expect(await apiAccess()).toEqual({ ok: false, problem: 'unauthorized' });
  });
});
