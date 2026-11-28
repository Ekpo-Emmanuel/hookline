import { deliveries, destinationCircuits, destinations } from '@hookline/db';
import { verifyHooklineSignature } from '@hookline/shared/signatures';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Config } from '../config.js';
import {
  createDelivery,
  destinationSecret,
  readAttempts,
  readDelivery,
} from '../testing/fixtures.js';
import { createWorkerEnvironment, pause, until } from '../testing/worker-env.js';
import { type RuntimeOptions, startDeliveryRuntime } from './delivery-runtime.js';

let env: Awaited<ReturnType<typeof createWorkerEnvironment>>;
const runtimes: { stop: () => Promise<void> }[] = [];
const prefixes = new Set<string>();

beforeAll(async () => {
  env = await createWorkerEnvironment();
});

beforeEach(async () => {
  env.receiver.requests.length = 0;
  env.receiver.respondWith((response) => response.writeHead(200).end('ok'));
  // Every test starts with nothing due, so that a sweeper sees only its own rows.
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
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.stop()));
});

afterAll(async () => {
  await Promise.all([...prefixes].map((prefix) => env.deleteQueueKeys(prefix)));
  await env.close();
});

function start(config: Config, options?: RuntimeOptions) {
  prefixes.add(config.queuePrefix);
  const runtime = startDeliveryRuntime(config, options);
  runtimes.push(runtime);
  return runtime;
}

/** No sweep happens after the one at startup. */
const NO_SWEEP = { SWEEP_INTERVAL_MS: '3600000' };

const newDelivery = (options: Parameters<typeof createDelivery>[1] = {}) =>
  createDelivery(env.db, {
    url: env.receiver.url,
    encryptionKey: env.encryptionKey,
    ...options,
  });

const status = async (id: string) => (await readDelivery(env.db, id)).status;

describe('delivering', () => {
  it('sends the stored bytes with a valid signature', async () => {
    const rawBody = Buffer.from([0x7b, 0x20, 0x00, 0xff, 0x0d, 0x0a, 0x7d]);
    const id = await newDelivery({
      rawBody,
      eventType: 'push',
      headers: {
        'content-type': 'application/x-test',
        'x-github-event': 'push',
        'x-github-delivery': 'gh-1',
        'x-github-hook-id': '7',
        'stripe-signature': 'do-not-forward',
        'x-hub-signature-256': 'do-not-forward',
        'x-custom': 'do-not-forward',
      },
    });

    start(env.config());
    await until(async () => (await status(id)) === 'delivered');

    expect(env.receiver.requests).toHaveLength(1);
    const [request] = env.receiver.requests;
    expect(request?.body.equals(rawBody)).toBe(true);
    expect(request?.headers).toMatchObject({
      'content-type': 'application/x-test',
      'user-agent': 'Hookline/1',
      'x-github-event': 'push',
      'x-github-delivery': 'gh-1',
      'x-github-hook-id': '7',
      'x-hookline-delivery-id': id,
      'x-hookline-event-type': 'push',
    });
    expect(JSON.stringify(request?.headers)).not.toContain('do-not-forward');
    const header = (name: string) => request?.headers[name] as string | undefined;
    expect(
      verifyHooklineSignature({
        rawBody: request?.body ?? Buffer.alloc(0),
        secret: destinationSecret,
        deliveryId: header('x-hookline-delivery-id'),
        timestamp: header('x-hookline-timestamp'),
        signature: header('x-hookline-signature'),
      }),
    ).toEqual({ valid: true });
    expect(await readAttempts(env.db, id)).toMatchObject([
      { outcome: 'success', responseStatus: 200, responseSnippet: 'ok' },
    ]);
  });

  it('encodes an event type that is not a legal header', async () => {
    const id = await newDelivery({ eventType: 'naïve\r\nx: y' });

    start(env.config());
    await until(async () => (await status(id)) === 'delivered');

    expect(env.receiver.requests[0]?.headers['x-hookline-event-type']).toBe(
      encodeURIComponent('naïve\r\nx: y'),
    );
  });

  it('schedules the retry itself, without help from the sweeper', async () => {
    const config = env.config(NO_SWEEP);
    env.receiver.respondWith((response) =>
      response.writeHead(env.receiver.requests.length === 1 ? 500 : 200).end(),
    );
    // The lowest jitter: 5 s after the first failure.
    start(config, { random: () => 0 });
    await pause(300);
    const id = await newDelivery();
    const queue = await env.createQueue(config.queuePrefix);
    await queue.enqueue({ deliveryId: id, attemptCount: 0 });
    await queue.close();

    await until(async () => (await status(id)) === 'delivered', 15_000);

    const attempts = await readAttempts(env.db, id);
    expect(attempts).toMatchObject([
      { attemptNumber: 1, outcome: 'http_error', responseStatus: 500 },
      { attemptNumber: 2, outcome: 'success' },
    ]);
    const gap = (attempts[1]?.startedAt.getTime() ?? 0) - (attempts[0]?.finishedAt?.getTime() ?? 0);
    expect(gap).toBeGreaterThanOrEqual(5000);
    expect(gap).toBeLessThan(9000);
    expect(
      new Set(env.receiver.requests.map((request) => request.headers['x-hookline-delivery-id'])),
    ).toEqual(new Set([id]));
  });

  it('stops after the twelfth failed attempt', async () => {
    const id = await newDelivery();
    await env.db.update(deliveries).set({ attemptCount: 11 }).where(eq(deliveries.id, id));
    env.receiver.respondWith((response) => response.writeHead(503).end());

    start(env.config());
    await until(async () => (await status(id)) === 'dead');
    await pause(400);

    expect(env.receiver.requests).toHaveLength(1);
    expect(await readDelivery(env.db, id)).toMatchObject({ attemptCount: 12 });
  });

  it('records a blocked destination without sending, and schedules a retry', async () => {
    const id = await newDelivery({ url: 'https://169.254.169.254/latest/meta-data/' });

    start(env.config());
    await until(async () => (await readAttempts(env.db, id))[0]?.outcome != null);

    expect(await readAttempts(env.db, id)).toMatchObject([{ outcome: 'blocked_address' }]);
    expect(await status(id)).toBe('pending');
  });

  it('records a secret that cannot be decrypted as an internal error', async () => {
    const id = await newDelivery();
    const { destinationId } = await readDelivery(env.db, id);
    await env.db
      .update(destinations)
      .set({ signingSecretEncrypted: 'v1.broken' })
      .where(eq(destinations.id, destinationId));

    start(env.config());
    await until(async () => (await readAttempts(env.db, id))[0]?.outcome != null);

    expect(await readAttempts(env.db, id)).toMatchObject([{ outcome: 'internal_error' }]);
    expect(env.receiver.requests).toEqual([]);
  });
});

describe('the sweeper', () => {
  it('recovers a delivery whose enqueue was lost', async () => {
    const config = env.config();
    start(config);
    await pause(300);

    // Committed to Postgres, and never added to the queue.
    const id = await newDelivery();

    await until(async () => (await status(id)) === 'delivered');
    expect(env.receiver.requests).toHaveLength(1);
  });

  it('rebuilds a scheduled retry after Redis loses the queue', async () => {
    const config = env.config();
    env.receiver.respondWith((response) =>
      response.writeHead(env.receiver.requests.length === 1 ? 500 : 200).end(),
    );
    const first = start(config, { random: () => 0 });
    const id = await newDelivery();
    await until(async () => (await readAttempts(env.db, id))[0]?.outcome === 'http_error');
    // With no worker running, wipe the queue, including the delayed retry.
    await first.stop();
    expect(await env.deleteQueueKeys(config.queuePrefix)).toBeGreaterThan(0);

    start(config);

    await until(async () => (await status(id)) === 'delivered', 15_000);
    expect(env.receiver.requests).toHaveLength(2);
  });
});

describe('several workers', () => {
  it('send each delivery exactly once, with duplicate jobs and busy sweepers', async () => {
    const config = env.config({ SWEEP_INTERVAL_MS: '20' });
    env.receiver.respondWith((response) => {
      setTimeout(() => response.writeHead(200).end(), 100);
    });
    const ids = await Promise.all(Array.from({ length: 30 }, () => newDelivery()));
    for (let index = 0; index < 3; index++) start(config);
    const queue = await env.createQueue(config.queuePrefix);
    for (let round = 0; round < 5; round++) {
      await Promise.all(ids.map((id) => queue.enqueue({ deliveryId: id, attemptCount: 0 })));
      await pause(30);
    }
    await queue.close();

    // Shorter than the 60 s lease, so that a delivery left waiting on one still fails.
    await until(
      async () => (await Promise.all(ids.map(status))).every((s) => s === 'delivered'),
      30_000,
    );
    await pause(300);

    const received = env.receiver.requests.map(
      (request) => request.headers['x-hookline-delivery-id'],
    );
    expect(received.sort()).toEqual([...ids].sort());
  }, 60_000);
});

describe('one destination with a backlog', () => {
  /** `count` due deliveries to one destination. */
  async function backlog(count: number) {
    const ids = [await newDelivery()];
    const { destinationId, workspaceId } = await readDelivery(env.db, ids[0] ?? '');
    for (let i = 1; i < count; i++) {
      const id = await newDelivery({ workspaceId });
      await env.db.update(deliveries).set({ destinationId }).where(eq(deliveries.id, id));
      ids.push(id);
    }
    return { destinationId, ids };
  }

  const allDelivered = async (ids: string[]) =>
    (await Promise.all(ids.map(status))).every((s) => s === 'delivered');

  it('drains without waiting for sweeps, never more than 5 at a time', async () => {
    let inProgress = 0;
    let most = 0;
    env.receiver.respondWith((response) => {
      most = Math.max(most, ++inProgress);
      // Longer than several claims, which one workspace makes one at a time.
      setTimeout(() => {
        inProgress--;
        response.writeHead(200).end();
      }, 400);
    });
    const { ids } = await backlog(40);

    // Only the sweep at startup runs, and it can offer just 5.
    start(env.config(NO_SWEEP));
    await until(() => allDelivered(ids), 25_000);

    expect(most).toBeLessThanOrEqual(5);
    expect(most).toBeGreaterThan(1);
    expect(env.receiver.requests).toHaveLength(40);
  }, 40_000);

  it('opens the circuit, waits without using attempts, and delivers all after recovery', async () => {
    let healthy = false;
    env.receiver.respondWith((response) => response.writeHead(healthy ? 200 : 503).end());
    const { destinationId, ids } = await backlog(20);
    const config = env.config();
    const first = start(config);
    const circuit = async () => {
      const [row] = await env.db
        .select()
        .from(destinationCircuits)
        .where(eq(destinationCircuits.destinationId, destinationId));
      return row;
    };
    await until(async () => (await circuit())?.state === 'open', 20_000);
    await pause(700);
    const sent = env.receiver.requests.length;
    await pause(700);
    expect(env.receiver.requests).toHaveLength(sent);
    const used = await Promise.all(
      ids.map(async (id) => (await readDelivery(env.db, id)).attemptCount),
    );
    // Only the attempts already out when it opened: at least 5 and at most 9.
    const total = used.reduce((sum, n) => sum + n, 0);
    expect(total).toBeGreaterThanOrEqual(5);
    expect(total).toBeLessThanOrEqual(9);

    // A restart and a wiped queue must not lose anything.
    await first.stop();
    await env.deleteQueueKeys(config.queuePrefix);
    start(config);
    healthy = true;
    // Instead of waiting: the probe time and every backoff are over.
    await env.db
      .update(destinationCircuits)
      .set({ nextProbeAt: sql`now()` })
      .where(eq(destinationCircuits.destinationId, destinationId));
    await env.db
      .update(deliveries)
      .set({ nextAttemptAt: sql`now()` })
      .where(and(eq(deliveries.destinationId, destinationId), eq(deliveries.status, 'pending')));

    await until(() => allDelivered(ids), 25_000);
    expect((await circuit())?.state).toBe('closed');
  }, 60_000);
});

describe('an overdue delivery', () => {
  it('is expired by the sweeper of a real worker, and never sent', async () => {
    const id = await newDelivery();
    await env.db
      .update(deliveries)
      .set({ createdAt: new Date(Date.now() - 73 * 3_600_000) })
      .where(eq(deliveries.id, id));
    const messages: string[] = [];

    start(env.config(), { log: (message) => messages.push(message) });
    await until(async () => (await status(id)) === 'dead');
    await pause(500);

    expect(await readDelivery(env.db, id)).toMatchObject({
      deadReason: 'expired',
      attemptCount: 0,
    });
    expect(env.receiver.requests).toEqual([]);
    expect(messages).toContain('Expired 1 deliveries that were pending too long');
  });
});
