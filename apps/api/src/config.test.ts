import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const valid = {
  DATABASE_URL: 'postgres://localhost/db',
  REDIS_URL: 'redis://127.0.0.1:6379',
  ADMIN_API_KEY: 'a'.repeat(32),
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

  it('always acts in the default workspace with the admin key, whatever is set', () => {
    const tried = loadConfig({
      ...valid,
      ADMIN_WORKSPACE_ID: '0199b0a0-1111-7222-8333-944455556666',
      adminWorkspaceId: '0199b0a0-1111-7222-8333-944455556666',
    });

    expect(tried.adminWorkspaceId).toBe('00000000-0000-7000-8000-000000000001');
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

  it.each([
    'DATABASE_URL',
    'REDIS_URL',
    'ADMIN_API_KEY',
    'SECRET_ENCRYPTION_KEY',
    'PUBLIC_BASE_URL',
  ] as const)('requires %s', (name) => {
    expect(() => loadConfig({ ...valid, [name]: undefined })).toThrow(name);
    expect(() => loadConfig({ ...valid, [name]: '' })).toThrow(name);
  });

  it.each([
    ['ADMIN_API_KEY', 'short-admin-key'],
    ['SECRET_ENCRYPTION_KEY', 'not-a-real-key'],
    ['INGEST_MAX_BODY_BYTES', '0'],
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
    const load = () => loadConfig({ ...valid, ADMIN_API_KEY: 'short-admin-key' });

    expect(load).not.toThrow(/short-admin-key/);
  });
});
