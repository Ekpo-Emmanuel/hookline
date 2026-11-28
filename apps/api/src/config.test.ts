import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const valid = {
  DATABASE_URL: 'postgres://localhost/db',
  REDIS_URL: 'redis://127.0.0.1:6379',
  SECRET_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  PUBLIC_BASE_URL: 'https://hooks.example.com/',
};

describe('loadConfig', () => {
  it('applies defaults and trims the trailing slash', () => {
    expect(loadConfig(valid)).toMatchObject({
      publicBaseUrl: 'https://hooks.example.com',
      ingestMaxBodyBytes: 5 * 1024 * 1024,
      port: 3000,
      targetPolicy: { allowHttp: false },
    });
  });

  it('uses the documented limits and trusts no proxy, unless told otherwise', () => {
    const plain = loadConfig(valid);
    expect(plain.trustedProxyHops).toBe(0);
    expect(plain.limits).toEqual({
      unknownIngestToken: { capacity: 30, perSecond: 0.5 },
      ingest: { capacity: 200, perSecond: 50 },
      failedApiKey: { capacity: 30, perSecond: 0.5 },
      apiKeyRequests: { capacity: 600, perSecond: 10 },
      userRequests: { capacity: 600, perSecond: 10 },
    });

    const set = loadConfig({ ...valid, INGEST_RATE_PER_SECOND: '5', INGEST_BURST: '7' });
    expect(set.limits.ingest).toEqual({ capacity: 7, perSecond: 5 });
  });

  it.each([
    ['development', true],
    ['production', false],
    ['test', false],
    ['Development', false],
    [undefined, false],
  ])('with NODE_ENV=%s allows http destinations: %s', (nodeEnv, expected) => {
    expect(loadConfig({ ...valid, NODE_ENV: nodeEnv }).targetPolicy.allowHttp).toBe(expected);
  });

  it.each(['DATABASE_URL', 'REDIS_URL', 'SECRET_ENCRYPTION_KEY', 'PUBLIC_BASE_URL'] as const)(
    'requires %s',
    (name) => {
      expect(() => loadConfig({ ...valid, [name]: undefined })).toThrow(name);
      expect(() => loadConfig({ ...valid, [name]: '' })).toThrow(name);
    },
  );

  it.each([
    ['DEFAULT_WORKSPACE_OWNER_GITHUB_ID', 'someone'],
    ['SECRET_ENCRYPTION_KEY', 'not-a-real-key'],
    ['INGEST_MAX_BODY_BYTES', '0'],
    ['INGEST_RATE_PER_SECOND', '0'],
    ['INGEST_BURST', '0'],
    ['TRUSTED_PROXY_HOPS', 'yes'],
    ['INGEST_MAX_BODY_BYTES', '5mb'],
    ['PUBLIC_BASE_URL', 'ftp://example.com'],
  ])('rejects a bad %s', (name, value) => {
    expect(() => loadConfig({ ...valid, [name]: value })).toThrow(name);
  });

  it('refuses local delivery targets outside development and test', () => {
    const env = { ...valid, DELIVERY_ALLOWED_PRIVATE_TARGETS: '127.0.0.1:4000' };

    expect(() => loadConfig({ ...env, NODE_ENV: 'production' })).toThrow('development or test');
    expect(() => loadConfig(env)).toThrow('development or test');
    expect(() => loadConfig({ ...env, NODE_ENV: 'test' })).not.toThrow();
  });

  it('does not put secret values in the error', () => {
    const load = () => loadConfig({ ...valid, SECRET_ENCRYPTION_KEY: 'not-a-real-key' });

    expect(load).not.toThrow(/not-a-real-key/);
  });
});
