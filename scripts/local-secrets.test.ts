import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildLocalEnv, FILES, postgresFrom } from './local-secrets.mjs';

const script = fileURLToPath(new URL('local-secrets.mjs', import.meta.url));
// Made at run time, and with characters that a URL must escape: no fixed value to flag.
const PASSWORD = ['x', '@', '/', ':', '?', randomBytes(6).toString('hex')].join('');
const POSTGRES = { user: 'hookline', password: PASSWORD, database: 'hookline' };

const parse = (text: string) =>
  Object.fromEntries(
    text
      .trim()
      .split('\n')
      .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
  );

describe('the files that it builds', () => {
  const files = buildLocalEnv(POSTGRES);
  const names = (file: string) => Object.keys(parse(files[file] ?? ''));

  it('are the ones that Compose reads, and each holds only what its service needs', () => {
    expect(Object.keys(files).sort()).toEqual([...FILES].sort());
    expect(names('api.env').sort()).toEqual([
      'DASHBOARD_TOKEN_PUBLIC_KEY',
      'DATABASE_URL',
      'PUBLIC_BASE_URL',
      'REDIS_URL',
      'SECRET_ENCRYPTION_KEY',
    ]);
    expect(names('worker.env').sort()).toEqual([
      'DATABASE_URL',
      'PUBLIC_BASE_URL',
      'REDIS_URL',
      'SECRET_ENCRYPTION_KEY',
    ]);
    // The dashboard never holds the administrator's login or the encryption key.
    expect(names('web.env').sort()).toEqual([
      'AUTH_DATABASE_URL',
      'BETTER_AUTH_SECRET',
      'BETTER_AUTH_URL',
      'DASHBOARD_TOKEN_PRIVATE_KEY',
      'REDIS_URL',
    ]);
    expect(names('tools.env').sort()).toEqual([
      'AUTH_DATABASE_URL',
      'DATABASE_URL',
      'PUBLIC_BASE_URL',
    ]);
  });

  it('give the API and worker one encryption key of 32 bytes, and the dashboard its own login', () => {
    const api = parse(files['api.env'] ?? '');
    expect(Buffer.from(api['SECRET_ENCRYPTION_KEY'] ?? '', 'base64')).toHaveLength(32);
    expect(parse(files['worker.env'] ?? '')['SECRET_ENCRYPTION_KEY']).toBe(
      api['SECRET_ENCRYPTION_KEY'],
    );
    const web = parse(files['web.env'] ?? '');
    expect(web['AUTH_DATABASE_URL']).toMatch(
      /^postgres:\/\/hookline_auth_app:[0-9a-f]{48}@postgres:5432\//,
    );
    expect(parse(files['tools.env'] ?? '')['AUTH_DATABASE_URL']).toBe(web['AUTH_DATABASE_URL']);
    expect(parse(files['tools.env'] ?? '')['PUBLIC_BASE_URL']).toBe('http://127.0.0.1:3000');
    expect(web['BETTER_AUTH_URL']).toBe('http://127.0.0.1:3001');
  });

  it("escape the Postgres password, and use the service's name for the host", () => {
    const url = new URL(parse(files['api.env'] ?? '')['DATABASE_URL'] ?? '');
    expect(url.hostname).toBe('postgres');
    expect(decodeURIComponent(url.password)).toBe(PASSWORD);
  });

  it('differ on every run, and hold no fixed value', () => {
    const again = buildLocalEnv(POSTGRES);
    for (const name of FILES) {
      const first = parse(files[name] ?? '');
      const second = parse(again[name] ?? '');
      for (const key of [
        'SECRET_ENCRYPTION_KEY',
        'BETTER_AUTH_SECRET',
        'DASHBOARD_TOKEN_PRIVATE_KEY',
      ]) {
        if (key in first) expect(first[key]).not.toBe(second[key]);
      }
    }
  });

  it('pair the dashboard token keys', () => {
    // Ed25519 keys in DER: 48 bytes private (PKCS8), 44 bytes public (SPKI).
    const privateKey = parse(files['web.env'] ?? '')['DASHBOARD_TOKEN_PRIVATE_KEY'] ?? '';
    const publicKey = parse(files['api.env'] ?? '')['DASHBOARD_TOKEN_PUBLIC_KEY'] ?? '';
    expect(Buffer.from(privateKey, 'base64')).toHaveLength(48);
    expect(Buffer.from(publicKey, 'base64')).toHaveLength(44);
  });

  it('take bytes from the generator that it is given', () => {
    const fixed = buildLocalEnv(POSTGRES, (size) => Buffer.alloc(size, 7));
    expect(parse(fixed['api.env'] ?? '')['SECRET_ENCRYPTION_KEY']).toBe(
      Buffer.alloc(32, 7).toString('base64'),
    );
  });
});

describe('the Postgres login', () => {
  it('is the local default, or what .env gives Compose', () => {
    expect(postgresFrom('')).toEqual({
      user: 'hookline',
      password: 'hookline',
      database: 'hookline',
    });
    expect(postgresFrom('POSTGRES_PASSWORD=other\nPOSTGRES_DB=mine\nOTHER=x\n')).toEqual({
      user: 'hookline',
      password: 'other',
      database: 'mine',
    });
    expect(postgresFrom('POSTGRES_PASSWORD=\n').password).toBe('hookline');
  });
});

describe('the script', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(`${tmpdir()}/hookline-secrets-`);
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const run = (...args: string[]) =>
    spawnSync(process.execPath, [script, ...args], {
      env: { ...process.env, LOCAL_SECRETS_ROOT: dir },
      encoding: 'utf8',
    });
  const content = () => FILES.map((name) => readFileSync(`${dir}/.local/${name}`, 'utf8'));

  it('makes the files, and prints no value from them', () => {
    const result = run();

    expect(result.status).toBe(0);
    const text = content().join('\n');
    expect(text).toContain('SECRET_ENCRYPTION_KEY=');
    const printed = result.stdout + result.stderr;
    for (const line of text.split('\n')) {
      const value = line.slice(line.indexOf('=') + 1);
      if (value.length >= 8) expect(printed).not.toContain(value);
    }
    expect(printed).toContain('api.env');
  });

  it.skipIf(process.platform === 'win32')('keeps the files private to their owner', () => {
    run();
    expect(statSync(`${dir}/.local/web.env`).mode & 0o777).toBe(0o600);
  });

  it('changes nothing when the files are there', () => {
    run();
    const before = content();

    const again = run();

    expect(again.status).toBe(0);
    expect(again.stdout).toContain('Nothing was changed');
    expect(content()).toEqual(before);
  });

  it('refuses to guess when only some files are there, and changes nothing', () => {
    run();
    rmSync(`${dir}/.local/web.env`);
    const before = readFileSync(`${dir}/.local/api.env`, 'utf8');

    const result = run();

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('only partly there');
    expect(existsSync(`${dir}/.local/web.env`)).toBe(false);
    expect(readFileSync(`${dir}/.local/api.env`, 'utf8')).toBe(before);
  });

  it('makes new ones only when told to', () => {
    run();
    const before = content();

    expect(run('--force').status).toBe(0);

    const after = content();
    expect(after[0]).not.toBe(before[0]);
  });

  it('reads the Postgres login from .env in the root', () => {
    writeFileSync(`${dir}/.env`, `POSTGRES_PASSWORD=${randomBytes(6).toString('hex')}\n`);
    const password = readFileSync(`${dir}/.env`, 'utf8').split('=')[1]?.trim() ?? '';

    run();

    expect(readFileSync(`${dir}/.local/api.env`, 'utf8')).toContain(`:${password}@postgres`);
  });
});
