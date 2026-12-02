import { describe, expect, it } from 'vitest';
import { localDevRequestProblem } from './local-dev-request';

const BASE = 'http://127.0.0.1:3001';
const GOOD = { host: '127.0.0.1:3001', origin: BASE };

const problem = (changes: Partial<Record<string, string | null>>, base = BASE) => {
  const headers = new Headers();
  for (const [name, value] of Object.entries({ ...GOOD, ...changes })) {
    if (typeof value === 'string') headers.set(name, value);
  }
  return localDevRequestProblem(headers, base);
};

const NOT_LOCAL = [
  '',
  'hookline.example.com',
  'hookline.example.com:3001',
  '192.168.1.4:3001',
  '0.0.0.0:3001',
  '127.0.0.2:3001',
  '127.1:3001',
  '[::]:3001',
  '::1',
  '[::ffff:127.0.0.1]:3001',
  'localhost.',
  'localhost.evil.com',
  'evil.localhost',
  '127.0.0.1.evil.com',
  'user@127.0.0.1:3001',
  '127.0.0.1:3001@evil.com',
  'localhost:',
  'localhost:65536',
  'localhost:3001/path',
  'LOCALHOST:3001',
  'localhost, localhost',
];

describe('localDevRequestProblem', () => {
  it('lets a local request through', () => {
    expect(problem({})).toBeNull();
  });

  it.each(['localhost', 'localhost:3001', '127.0.0.1', '[::1]', '[::1]:3001'])(
    'takes %s as a local Host',
    (host) => {
      expect(problem({ host })).toBeNull();
    },
  );

  it.each([null, ...NOT_LOCAL])('refuses the Host %j', (host) => {
    expect(problem({ host })).toBe('host');
  });

  describe.each(['x-forwarded-host', 'x-original-host', 'x-host', 'x-forwarded-server'])(
    '%s',
    (name) => {
      it('may name local hosts', () => {
        expect(problem({ [name]: '127.0.0.1:3001' })).toBeNull();
        expect(problem({ [name]: 'localhost:3001, [::1]' })).toBeNull();
      });

      it.each(NOT_LOCAL.filter((value) => value !== 'localhost, localhost'))(
        'may not be %j',
        (value) => {
          expect(problem({ [name]: value })).toBe(name);
        },
      );

      it.each(['hookline.example.com, localhost', 'localhost, hookline.example.com', 'localhost,'])(
        'may not list another host or an empty one: %j',
        (value) => {
          expect(problem({ [name]: value })).toBe(name);
        },
      );
    },
  );

  it.each([
    'for=192.0.2.1;proto=http',
    'host=localhost:3001',
    'for="[::1]";host="[::1]:3001";proto=http',
    'for=192.0.2.1;Host=127.0.0.1, for=192.0.2.2',
  ])('lets Forwarded: %s through', (forwarded) => {
    expect(problem({ forwarded })).toBeNull();
  });

  it.each([
    '',
    'host=hookline.example.com',
    'HOST=hookline.example.com',
    ' host =hookline.example.com',
    'for=1.2.3.4;host="hookline.example.com"',
    'host=localhost, host=hookline.example.com',
    'host=localhost;host=hookline.example.com',
    'host="localhost,evil.com"',
    'host=',
    'hookline.example.com',
  ])('refuses Forwarded: %j', (forwarded) => {
    expect(problem({ forwarded })).toBe('forwarded');
  });

  it.each([
    null,
    'null',
    '',
    'http://localhost:3001',
    'http://127.0.0.1:3000',
    'http://127.0.0.1',
    'https://127.0.0.1:3001',
    'http://127.0.0.1:3001/',
    'http://127.0.0.1:3001.evil.com',
    'https://hookline.example.com',
    `${BASE}, ${BASE}`,
  ])('refuses the Origin %j', (origin) => {
    expect(problem({ origin })).toBe('origin');
  });

  it('compares Origin with the origin of the configured address', () => {
    expect(problem({ origin: BASE }, `${BASE}/`)).toBeNull();
    expect(problem({ origin: BASE }, 'http://localhost:3001')).toBe('origin');
  });
});
