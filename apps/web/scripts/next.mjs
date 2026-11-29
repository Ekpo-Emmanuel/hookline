/**
 * Runs the Next.js CLI. From the repository's .env, the dashboard is given only its own
 * variables: not the database URL, not the encryption key, and not NODE_ENV, which
 * Next.js sets itself.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { parseEnv } from 'node:util';

const DASHBOARD_VARIABLES = [
  'AUTH_DATABASE_URL',
  'BETTER_AUTH_SECRET',
  'BETTER_AUTH_URL',
  'GITHUB_CLIENT_ID',
  'GITHUB_CLIENT_SECRET',
  'ALLOWED_GITHUB_IDS',
  'DASHBOARD_TOKEN_PRIVATE_KEY',
  'HOOKLINE_API_URL',
  'LOCAL_ONLY_HTTP_API_HOSTS',
  'LOCAL_ONLY_DEV_LOGIN',
  'REDIS_URL',
  'QUEUE_PREFIX',
  'TRUSTED_PROXY_HOPS',
];

const envFile = new URL('../../../.env', import.meta.url);
const env = { ...process.env, NEXT_TELEMETRY_DISABLED: '1' };
if (existsSync(envFile)) {
  const values = parseEnv(readFileSync(envFile, 'utf8'));
  for (const name of DASHBOARD_VARIABLES) {
    // A variable that is already set wins over the file.
    if (env[name] === undefined && values[name] !== undefined) env[name] = values[name];
  }
}

const [command, ...rest] = process.argv.slice(2);
// Loopback only. Deploying the dashboard is not covered yet.
const address = command === 'build' ? [] : ['--hostname', '127.0.0.1', '--port', '3001'];
const next = createRequire(import.meta.url).resolve('next/dist/bin/next');
const child = spawn(process.execPath, [next, command, ...address, ...rest], {
  env,
  stdio: 'inherit',
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal));
}
child.on('exit', (code) => process.exit(code ?? 1));
