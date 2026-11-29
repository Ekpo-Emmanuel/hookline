/** LOCAL_ONLY_HTTP_API_HOSTS: which API addresses the dashboard accepts. */
import { generateKeyPairSync } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { register } from '../instrumentation';
import { apiAddressWarning, loadApiConfig } from './api-config';

// The startup check of the auth database is not what is tested here.
vi.mock('./auth-database-check', () => ({ assertLimitedLogin: () => Promise.resolve() }));
vi.mock('pg', () => ({
  default: {
    Pool: class {
      end = () => Promise.resolve();
    },
  },
}));

const key = generateKeyPairSync('ed25519')
  .privateKey.export({ format: 'der', type: 'pkcs8' })
  .toString('base64');

const env = (url: string, hosts?: string, dashboard = 'http://127.0.0.1:3001') => ({
  HOOKLINE_API_URL: url,
  DASHBOARD_TOKEN_PRIVATE_KEY: key,
  BETTER_AUTH_URL: dashboard,
  ...(hosts === undefined ? {} : { LOCAL_ONLY_HTTP_API_HOSTS: hosts }),
});

describe('by default', () => {
  it.each([
    'http://api:3000',
    'http://sink:4000',
    'http://10.0.0.5:3000',
    'http://172.18.0.2:3000',
    'http://example.com',
    'http://localhost.example.com',
  ])('refuses %s', (url) => {
    expect(() => loadApiConfig(env(url))).toThrow('HOOKLINE_API_URL');
    expect(() => loadApiConfig(env(url, ''))).toThrow('HOOKLINE_API_URL');
    expect(apiAddressWarning(env(url))).toBeUndefined();
  });

  it.each(['https://api.example.com', 'http://127.0.0.1:3000', 'http://localhost:3000'])(
    'still accepts %s',
    (url) => {
      expect(loadApiConfig(env(url)).baseUrl).toBe(url);
    },
  );
});

describe('with api:3000 allowed', () => {
  it('accepts exactly that address', () => {
    expect(loadApiConfig(env('http://api:3000', 'api:3000')).baseUrl).toBe('http://api:3000');
  });

  it.each([
    'http://api',
    'http://api:3001',
    'http://api.:3000',
    'http://api.example.com:3000',
    'http://api2:3000',
    'http://10.0.0.5:3000',
    'http://example.com',
    'ftp://api:3000',
  ])('still refuses %s', (url) => {
    expect(() => loadApiConfig(env(url, 'api:3000'))).toThrow('HOOKLINE_API_URL');
  });

  it('still wants an origin and nothing more', () => {
    for (const url of ['http://api:3000/path', 'http://user@api:3000']) {
      expect(() => loadApiConfig(env(url, 'api:3000'))).toThrow('must be an origin');
    }
  });

  it('takes port 80 as listed', () => {
    expect(loadApiConfig(env('http://api', 'api:80')).baseUrl).toBe('http://api');
  });

  it.each(['https://dashboard.example.com', 'http://192.168.1.4:3001', ''])(
    'will not start while the dashboard is at %j',
    (dashboard) => {
      expect(() => loadApiConfig(env('http://api:3000', 'api:3000', dashboard))).toThrow(
        'BETTER_AUTH_URL must be on',
      );
      // Even if the API's address would be fine without it.
      expect(() => loadApiConfig(env('https://a.example.com', 'api:3000', dashboard))).toThrow(
        'BETTER_AUTH_URL must be on',
      );
    },
  );

  it.each(['localhost:3000', 'api', '10.0.0.5:3000', 'api.internal:3000', '*:3000'])(
    'refuses the entry %s',
    (hosts) => {
      expect(() => loadApiConfig(env('https://a.example.com', hosts))).toThrow(
        'LOCAL_ONLY_HTTP_API_HOSTS',
      );
    },
  );
});

describe('at startup', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  async function warningsFrom(values: Record<string, string>) {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (const [name, value] of Object.entries({
      NEXT_RUNTIME: 'nodejs',
      LOCAL_ONLY_HTTP_API_HOSTS: '',
      AUTH_DATABASE_URL: 'postgres://unused',
      BETTER_AUTH_SECRET: 's'.repeat(32),
      GITHUB_CLIENT_ID: 'id',
      GITHUB_CLIENT_SECRET: 'secret',
      ALLOWED_GITHUB_IDS: '1',
      ...values,
    })) {
      vi.stubEnv(name, value);
    }
    await register();
    return warned.mock.calls.map(([message]) => String(message));
  }

  it('warns loudly while the allowance is on', async () => {
    const messages = await warningsFrom(env('http://api:3000', 'api:3000'));

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('LOCAL-ONLY ALLOWANCE ENABLED: LOCAL_ONLY_HTTP_API_HOSTS');
    expect(messages[0]).toContain('api:3000');
  });

  it('says nothing while it is off', async () => {
    expect(await warningsFrom(env('http://127.0.0.1:3000'))).toEqual([]);
  });
});
