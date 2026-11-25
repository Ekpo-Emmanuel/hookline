import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const valid = {
  DATABASE_URL: 'postgres://localhost/db',
  REDIS_URL: 'redis://127.0.0.1:6379',
  SECRET_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  PUBLIC_BASE_URL: 'https://hooks.example.com',
};

describe('worker configuration', () => {
  it('has the documented defaults', () => {
    expect(loadConfig(valid)).toMatchObject({
      queuePrefix: 'hookline',
      concurrency: 20,
      timeoutMs: 15_000,
      leaseMs: 60_000,
      sweepIntervalMs: 5000,
      shutdownGraceMs: 20_000,
    });
  });

  it.each(['DATABASE_URL', 'REDIS_URL', 'SECRET_ENCRYPTION_KEY', 'PUBLIC_BASE_URL'])(
    'requires %s',
    (name) => {
      expect(() => loadConfig({ ...valid, [name]: undefined })).toThrow(name);
    },
  );

  it('requires a lease of at least twice the timeout', () => {
    const load = (lease: string) =>
      loadConfig({ ...valid, DELIVERY_TIMEOUT_MS: '1000', DELIVERY_LEASE_MS: lease });

    expect(() => load('1999')).toThrow('DELIVERY_LEASE_MS');
    expect(() => load('2000')).not.toThrow();
  });

  it.each(['production', undefined])(
    'refuses local delivery targets when NODE_ENV is %s',
    (nodeEnv) => {
      const env = {
        ...valid,
        NODE_ENV: nodeEnv,
        DELIVERY_ALLOWED_PRIVATE_TARGETS: '127.0.0.1:4000',
      };

      expect(() => loadConfig(env)).toThrow('development or test');
    },
  );
});
