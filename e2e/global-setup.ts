import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startDashboard } from './dashboard';
import { ALLOWED_IDS } from './people.mjs';
import type { Stack } from './stack';

const root = fileURLToPath(new URL('..', import.meta.url));
const PORT = 3101;

export default async function globalSetup() {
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
  const stopStack = async () => {
    stack.stdin.end();
    await stackExit;
  };
  const dashboard = await startDashboard({
    port: PORT,
    logName: 'dashboard.log',
    // GitHub is faked inside this server only.
    nodeOptions: ['--import', pathToFileURL(`${root}/e2e/fake-github.mjs`).href],
    env: {
      HOOKLINE_API_URL: details.apiUrl,
      DASHBOARD_TOKEN_PRIVATE_KEY: details.dashboardPrivateKey,
      AUTH_DATABASE_URL: details.authDatabaseUrl,
      BETTER_AUTH_SECRET: authSecret,
      BETTER_AUTH_URL: `http://127.0.0.1:${String(PORT)}`,
      GITHUB_CLIENT_ID: 'e2e-client-id',
      GITHUB_CLIENT_SECRET: clientSecret,
      ALLOWED_GITHUB_IDS: ALLOWED_IDS,
      // So that this dashboard is tested as it is by default, whatever .env says.
      LOCAL_ONLY_DEV_LOGIN: '',
      // So that the sign-in counts of one run reach no other run, and not development.
      QUEUE_PREFIX: `hookline-test-e2e-${randomBytes(6).toString('hex')}`,
    },
  }).catch(async (error: unknown) => {
    await stopStack();
    throw error;
  });

  const stop = async () => {
    await dashboard.stop();
    await stopStack();
  };

  process.env['E2E_STACK'] = JSON.stringify(details);
  // To look for in the log: none may ever be there.
  process.env['E2E_DASHBOARD_SECRETS'] = JSON.stringify([
    authSecret,
    clientSecret,
    details.dashboardPrivateKey,
    new URL(details.authDatabaseUrl).password,
    'fake-token-',
  ]);
  process.env['E2E_DASHBOARD_LOG'] = dashboard.logFile;
  return stop;
}
