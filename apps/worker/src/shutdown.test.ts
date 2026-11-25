/**
 * Shutdown and crashes. The process tests run the real compiled worker (`pnpm test`
 * builds first) with short timings.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { deliveries } from '@hookline/db';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Config } from './config.js';
import { startDeliveryRuntime } from './delivery/delivery-runtime.js';
import { createDelivery, readAttempts, readDelivery } from './testing/fixtures.js';
import { createWorkerEnvironment, pause, until } from './testing/worker-env.js';

const workerEntry = fileURLToPath(new URL('../dist/main.js', import.meta.url));
const FAST = { DELIVERY_TIMEOUT_MS: '5000', DELIVERY_LEASE_MS: '10000', SWEEP_INTERVAL_MS: '100' };
/**
 * Starting a worker process takes about 6 seconds on an idle 4-core Windows machine, and
 * took up to 52 with the CPU heavily oversubscribed.
 */
const PROCESS_START_MS = 90_000;

let env: Awaited<ReturnType<typeof createWorkerEnvironment>>;
const processes: ChildProcess[] = [];
const prefixes: string[] = [];

beforeAll(async () => {
  env = await createWorkerEnvironment();
});

beforeEach(async () => {
  env.receiver.requests.length = 0;
  await env.db
    .update(deliveries)
    .set({
      status: 'dead',
      deadAt: new Date(),
      deadReason: 'attempts_exhausted',
      nextAttemptAt: null,
      lockedUntil: null,
    })
    .where(eq(deliveries.status, 'pending'));
});

afterEach(async () => {
  await Promise.all(processes.splice(0).map(kill));
});

afterAll(async () => {
  await Promise.all(prefixes.map((prefix) => env.deleteQueueKeys(prefix)));
  await env.close();
});

const newDelivery = () =>
  createDelivery(env.db, { url: env.receiver.url, encryptionKey: env.encryptionKey });

const status = async (id: string) => (await readDelivery(env.db, id)).status;

/** The receiver keeps the first request open until `release` is called. */
function holdFirstRequest() {
  let release: () => void = () => undefined;
  env.receiver.respondWith((response) => {
    if (env.receiver.requests.length === 1) {
      release = () => response.writeHead(200).end();
    } else {
      response.writeHead(200).end();
    }
  });
  return {
    arrived: (timeoutMs?: number) => until(() => env.receiver.requests.length === 1, timeoutMs),
    release: () => {
      release();
    },
  };
}

const sentIds = () =>
  env.receiver.requests.map((request) => request.headers['x-hookline-delivery-id']);

function inProcess(config: Config) {
  prefixes.push(config.queuePrefix);
  return startDeliveryRuntime(config);
}

function startWorkerProcess(overrides: NodeJS.ProcessEnv) {
  const environment = env.environment(overrides);
  prefixes.push(environment['QUEUE_PREFIX'] ?? '');
  // No --env-file, so only these settings reach the worker.
  const child = spawn(process.execPath, [workerEntry], {
    env: { ...process.env, ...environment },
    stdio: 'pipe',
  });
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
  processes.push(child);
  return { child, environment, output: () => output };
}

const hasExited = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;

async function kill(child: ChildProcess): Promise<void> {
  if (hasExited(child)) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill('SIGKILL');
  await exited;
}

describe('a worker killed mid-delivery', () => {
  it('does not lose the delivery: another worker sends it again', async () => {
    const held = holdFirstRequest();
    const id = await newDelivery();
    const first = startWorkerProcess(FAST);
    await held.arrived(PROCESS_START_MS);

    // No chance to clean up, as in a crash.
    await kill(first.child);
    expect(await readDelivery(env.db, id)).toMatchObject({ status: 'pending', attemptCount: 1 });
    expect((await readDelivery(env.db, id)).lockedUntil).not.toBeNull();

    // The same queue, so the dead worker's job is still in Redis.
    startWorkerProcess(first.environment);
    await until(async () => (await status(id)) === 'delivered', PROCESS_START_MS);

    expect(sentIds()).toEqual([id, id]);
    const attempts = await readAttempts(env.db, id);
    expect(attempts).toMatchObject([
      { attemptNumber: 1, outcome: 'abandoned' },
      { attemptNumber: 2, outcome: 'success' },
    ]);
    // Not before the dead worker's lease expired.
    const gap = (attempts[1]?.startedAt.getTime() ?? 0) - (attempts[0]?.startedAt.getTime() ?? 0);
    expect(gap).toBeGreaterThanOrEqual(10_000);
  }, 240_000);
});

describe('shutting down', () => {
  it('lets a running delivery finish within the grace period', async () => {
    const held = holdFirstRequest();
    const id = await newDelivery();
    const runtime = inProcess(env.config({ SHUTDOWN_GRACE_MS: '5000' }));
    await held.arrived();
    let stopped = false;

    const stopping = runtime.stop().then(() => (stopped = true));
    await pause(300);
    expect(stopped).toBe(false);
    held.release();
    await stopping;

    expect(await status(id)).toBe('delivered');
    expect(await readAttempts(env.db, id)).toMatchObject([{ outcome: 'success' }]);
  });

  it('takes no new deliveries once it has started', async () => {
    const held = holdFirstRequest();
    await newDelivery();
    const runtime = inProcess(env.config({ SHUTDOWN_GRACE_MS: '5000' }));
    await held.arrived();

    const stopping = runtime.stop();
    const late = await newDelivery();
    await pause(500);
    held.release();
    await stopping;

    expect(await readDelivery(env.db, late)).toMatchObject({ status: 'pending', attemptCount: 0 });
  });

  it('aborts after the grace period and releases the delivery, due now', async () => {
    const held = holdFirstRequest();
    const id = await newDelivery();
    const runtime = inProcess(env.config({ SHUTDOWN_GRACE_MS: '300' }));
    await held.arrived();
    const started = Date.now();

    await runtime.stop();

    expect(Date.now() - started).toBeLessThan(5000);
    const row = await readDelivery(env.db, id);
    expect(row).toMatchObject({ status: 'pending', lockedUntil: null, attemptCount: 1 });
    expect(row.nextAttemptAt?.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    expect(await readAttempts(env.db, id)).toMatchObject([{ outcome: 'aborted' }]);

    // Another worker picks it up without waiting for the lease.
    const next = inProcess(env.config());
    await until(async () => (await status(id)) === 'delivered', 3000);
    await next.stop();
  });

  // Windows has no SIGTERM: kill() ends the process at once. CI runs this on Linux.
  it.skipIf(process.platform === 'win32')(
    'on SIGTERM, finishes the running delivery and exits',
    async () => {
      const held = holdFirstRequest();
      const id = await newDelivery();
      const worker = startWorkerProcess({ DELIVERY_TIMEOUT_MS: '10000' });
      await held.arrived(PROCESS_START_MS);
      const exited = new Promise((resolve) => worker.child.once('exit', resolve));

      worker.child.kill('SIGTERM');
      await pause(500);
      expect(hasExited(worker.child)).toBe(false);
      held.release();
      await exited;

      // NestJS re-raises the signal after its shutdown hooks have run.
      expect(worker.child.signalCode ?? worker.child.exitCode).toBe('SIGTERM');
      expect(await status(id)).toBe('delivered');
    },
    180_000,
  );
});
