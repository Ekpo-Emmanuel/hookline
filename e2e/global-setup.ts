import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createWriteStream, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ALLOWED_IDS } from './people.mjs';
import type { Stack } from './stack';

const root = fileURLToPath(new URL('..', import.meta.url));
const web = `${root}/apps/web`;
const PORT = 3101;
const LOGIN = `http://127.0.0.1:${String(PORT)}/login`;

const answers = () =>
  fetch(LOGIN).then(
    (response) => response.ok,
    () => false,
  );

export default async function globalSetup() {
  // A server that is already there would be tested instead of this build.
  if (await answers()) throw new Error(`Something already answers on port ${String(PORT)}`);

  const stack = spawn(
    process.execPath,
    ['--env-file-if-exists=.env', 'apps/api/dist/testing/e2e-stack.js'],
    { cwd: root, stdio: ['pipe', 'pipe', 'inherit'] },
  );
  const stackExit = new Promise((resolve) => stack.once('exit', resolve));
  const details = await new Promise<Stack>((resolve, reject) => {
    let output = '';
    stack.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
      const line = /^E2E_STACK (.*)$/m.exec(output)?.[1];
      if (line !== undefined) resolve(JSON.parse(line) as Stack);
    });
    stack.once('exit', (code) => {
      reject(new Error(`The test stack stopped with code ${String(code)}`));
    });
  });

  const authSecret = randomBytes(32).toString('base64url');
  const clientSecret = randomBytes(20).toString('hex');
  mkdirSync(`${root}/e2e/.results-server`, { recursive: true });
  const logFile = `${root}/e2e/.results-server/dashboard.log`;
  const log = createWriteStream(logFile);
  // The Next.js binary itself, so that stopping it stops the server on every system.
  const next = createRequire(`${web}/package.json`).resolve('next/dist/bin/next');
  const server = spawn(
    process.execPath,
    [
      // GitHub is faked inside this server only.
      '--import',
      pathToFileURL(`${root}/e2e/fake-github.mjs`).href,
      next,
      'start',
      '--hostname',
      '127.0.0.1',
      '--port',
      String(PORT),
    ],
    {
      cwd: web,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        NEXT_TELEMETRY_DISABLED: '1',
        HOOKLINE_API_URL: details.apiUrl,
        DASHBOARD_TOKEN_PRIVATE_KEY: details.dashboardPrivateKey,
        AUTH_DATABASE_URL: details.authDatabaseUrl,
        BETTER_AUTH_SECRET: authSecret,
        BETTER_AUTH_URL: `http://127.0.0.1:${String(PORT)}`,
        GITHUB_CLIENT_ID: 'e2e-client-id',
        GITHUB_CLIENT_SECRET: clientSecret,
        ALLOWED_GITHUB_IDS: ALLOWED_IDS,
        // So that the sign-in counts of one run reach no other run, and not development.
        QUEUE_PREFIX: `hookline-test-e2e-${randomBytes(6).toString('hex')}`,
      },
    },
  );
  server.stdout.pipe(log, { end: false });
  server.stderr.pipe(log, { end: false });
  const serverExit = new Promise((resolve) => server.once('exit', resolve));

  const stop = async () => {
    server.kill();
    await serverExit;
    stack.stdin.end();
    await stackExit;
    log.end();
  };

  const deadline = Date.now() + 60_000;
  while (!(await answers())) {
    if (Date.now() > deadline || server.exitCode !== null) {
      await stop();
      throw new Error(`The dashboard did not start. See ${logFile}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  process.env['E2E_STACK'] = JSON.stringify(details);
  // To look for in the log: none may ever be there.
  process.env['E2E_DASHBOARD_SECRETS'] = JSON.stringify([
    authSecret,
    clientSecret,
    details.dashboardPrivateKey,
    new URL(details.authDatabaseUrl).password,
    'fake-token-',
  ]);
  process.env['E2E_DASHBOARD_LOG'] = logFile;
  return stop;
}
