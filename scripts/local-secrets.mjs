/**
 * Makes the secrets that the local Docker Compose stack needs, one file per service in
 * `.local/` (which is never committed). Nothing it makes is printed.
 *
 *   node scripts/local-secrets.mjs [--force]
 *
 * Run it once before `docker compose up`. It changes nothing that is already there:
 * `--force` replaces every file, and then the signing secrets that Hookline stored
 * under the old encryption key can no longer be read.
 *
 * The Postgres login is not made here. Compose gives Postgres POSTGRES_USER,
 * POSTGRES_PASSWORD and POSTGRES_DB from `.env` or the local defaults, and this script
 * reads the same values, so that the services use what Postgres was started with.
 */
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const DIRECTORY = '.local';
export const FILES = ['api.env', 'worker.env', 'web.env', 'tools.env'];
/** Where a service reaches the other services, inside the Compose network. */
export const API_ORIGIN = 'http://127.0.0.1:3000';
export const WEB_ORIGIN = 'http://127.0.0.1:3001';

const encode = encodeURIComponent;

/**
 * The files' contents, by name. `random` makes bytes; tests pass a fake one.
 * @param {{ user: string; password: string; database: string }} postgres
 */
export function buildLocalEnv(postgres, random = randomBytes) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const der = (key, type) => key.export({ format: 'der', type }).toString('base64');
  const database = `postgres://${encode(postgres.user)}:${encode(postgres.password)}@postgres:5432/${encode(postgres.database)}`;
  // Letters and digits only, so that it needs no escaping inside the database URL.
  const authDatabase = `postgres://hookline_auth_app:${random(24).toString('hex')}@postgres:5432/${encode(postgres.database)}`;
  const redis = 'redis://redis:6379';
  const encryptionKey = random(32).toString('base64');

  const lines = (values) =>
    `${Object.entries(values)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n')}\n`;
  return {
    'api.env': lines({
      DATABASE_URL: database,
      REDIS_URL: redis,
      SECRET_ENCRYPTION_KEY: encryptionKey,
      PUBLIC_BASE_URL: API_ORIGIN,
      DASHBOARD_TOKEN_PUBLIC_KEY: der(publicKey, 'spki'),
    }),
    'worker.env': lines({
      DATABASE_URL: database,
      REDIS_URL: redis,
      SECRET_ENCRYPTION_KEY: encryptionKey,
      PUBLIC_BASE_URL: API_ORIGIN,
    }),
    'web.env': lines({
      AUTH_DATABASE_URL: authDatabase,
      BETTER_AUTH_SECRET: random(32).toString('base64url'),
      BETTER_AUTH_URL: WEB_ORIGIN,
      DASHBOARD_TOKEN_PRIVATE_KEY: der(privateKey, 'pkcs8'),
      REDIS_URL: redis,
    }),
    // The migrations, the dashboard's limited login, and the local user. The one place
    // beside the API and worker that holds the administrator's database URL.
    'tools.env': lines({
      DATABASE_URL: database,
      AUTH_DATABASE_URL: authDatabase,
      PUBLIC_BASE_URL: API_ORIGIN,
    }),
  };
}

/** What Compose will start Postgres with: `.env`, then the local defaults. */
export function postgresFrom(envText) {
  const values = envText ? parseEnv(envText) : {};
  return {
    user: values.POSTGRES_USER || 'hookline',
    password: values.POSTGRES_PASSWORD || 'hookline',
    database: values.POSTGRES_DB || 'hookline',
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  // The variable is for tests, which must not write into the repository.
  const root = process.env.LOCAL_SECRETS_ROOT ?? fileURLToPath(new URL('..', import.meta.url));
  const dir = `${root}/${DIRECTORY}`;
  const force = process.argv.includes('--force');
  const present = FILES.filter((name) => existsSync(`${dir}/${name}`));

  if (present.length === FILES.length && !force) {
    console.log(`The secrets are already in ${DIRECTORY}/. Nothing was changed.`);
  } else if (present.length > 0 && !force) {
    throw new Error(
      `${DIRECTORY}/ is only partly there (${present.join(', ')}). Remove it, or use --force to make every file again.`,
    );
  } else {
    const envFile = `${root}/.env`;
    const files = buildLocalEnv(
      postgresFrom(existsSync(envFile) ? readFileSync(envFile, 'utf8') : ''),
    );
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(`${dir}/${name}`, text, { mode: 0o600 });
    }
    console.log(
      `Made ${FILES.join(', ')} in ${DIRECTORY}/. They hold secrets: do not share or commit them.`,
    );
  }
}
