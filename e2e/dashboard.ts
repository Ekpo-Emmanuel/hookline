/** Starts a built dashboard with `next start`, on the loopback interface. */
import { spawn } from 'node:child_process';
import { createWriteStream, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const web = `${root}/apps/web`;

export async function startDashboard({
  port,
  env,
  logName,
  nodeOptions = [],
}: {
  port: number;
  env: Record<string, string>;
  logName: string;
  nodeOptions?: string[];
}) {
  const login = `http://127.0.0.1:${String(port)}/login`;
  const answers = () =>
    fetch(login).then(
      (response) => response.ok,
      () => false,
    );
  // A server that is already there would be tested instead of this build.
  if (await answers()) throw new Error(`Something already answers on port ${String(port)}`);

  mkdirSync(`${root}/e2e/.results-server`, { recursive: true });
  const logFile = `${root}/e2e/.results-server/${logName}`;
  const log = createWriteStream(logFile);
  // The Next.js binary itself, so that stopping it stops the server on every system.
  const next = createRequire(`${web}/package.json`).resolve('next/dist/bin/next');
  const server = spawn(
    process.execPath,
    [...nodeOptions, next, 'start', '--hostname', '127.0.0.1', '--port', String(port)],
    {
      cwd: web,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1', ...env },
    },
  );
  server.stdout.pipe(log, { end: false });
  server.stderr.pipe(log, { end: false });
  const exit = new Promise((resolve) => server.once('exit', resolve));

  const stop = async () => {
    server.kill();
    await exit;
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
  return { logFile, stop };
}
