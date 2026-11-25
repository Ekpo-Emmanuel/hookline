import { randomUUID } from 'node:crypto';
import { deliveries, deliveryAttempts, destinationCircuits, destinations } from '@hookline/db';
import { testRedisUrl } from '@hookline/queue/testing';
import { encryptSecret } from '@hookline/shared/secrets';
import { loadConfig } from '@hookline/worker/config';
import { startDeliveryRuntime } from '@hookline/worker/runtime';
import { startReceiver } from '@hookline/worker/testing';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApp } from './test-app.js';
import {
  createDelivery,
  createDestination,
  createSource,
  createWorkspace,
} from './testing/seed.js';

let app: Awaited<ReturnType<typeof startTestApp>>;

beforeAll(async () => {
  app = await startTestApp();
});

afterAll(async () => {
  await app.stop();
});

interface Destination {
  id: string;
  circuit: {
    state: string;
    pausedAt: string | null;
    consecutiveFailures: number;
    nextProbeAt: string | null;
  };
}

async function act(id: string, action: 'pause' | 'resume'): Promise<Destination> {
  const response = await app.admin('POST', `/destinations/${id}/${action}`);
  expect(response.status, response.text).toBe(200);
  return response.body as Destination;
}

const openCircuit = (destinationId: string) =>
  app.db
    .update(destinationCircuits)
    .set({
      state: 'open',
      consecutiveFailures: 5,
      openedAt: sql`now()`,
      cooldownMs: 600_000,
      nextProbeAt: sql`now() + interval '10 minutes'`,
    })
    .where(eq(destinationCircuits.destinationId, destinationId));

describe('pause and resume', () => {
  it('show a new destination as closed and not paused', async () => {
    const response = await app.admin('POST', '/destinations', {
      name: 'new',
      url: 'https://example.com/hook',
    });

    expect(response.body).toMatchObject({
      circuit: { state: 'closed', pausedAt: null, consecutiveFailures: 0, nextProbeAt: null },
    });
  });

  it('are safe to repeat, and keep the time of the first pause', async () => {
    const id = await createDestination(app.db);

    const first = await act(id, 'pause');
    const again = await act(id, 'pause');

    expect(first.circuit.pausedAt).not.toBeNull();
    expect(again.circuit.pausedAt).toBe(first.circuit.pausedAt);
    expect((await act(id, 'resume')).circuit.pausedAt).toBeNull();
    expect((await act(id, 'resume')).circuit.pausedAt).toBeNull();
  });

  it('restart the age limit only when a resume lifts a pause', async () => {
    const id = await createDestination(app.db);
    const resumedAt = async () => {
      const [row] = await app.db
        .select({ resumedAt: destinationCircuits.resumedAt })
        .from(destinationCircuits)
        .where(eq(destinationCircuits.destinationId, id));
      return row?.resumedAt;
    };
    const longAgo = new Date('2020-01-01T00:00:00Z');

    // Resume also closes an open circuit. That alone must not restart the limit.
    await openCircuit(id);
    await act(id, 'resume');
    expect(await resumedAt()).toBeNull();

    await act(id, 'pause');
    expect(await resumedAt()).toBeNull();
    await act(id, 'resume');
    expect(await resumedAt()).toBeInstanceOf(Date);

    await app.db
      .update(destinationCircuits)
      .set({ resumedAt: longAgo })
      .where(eq(destinationCircuits.destinationId, id));
    await act(id, 'resume');
    await act(id, 'pause');
    expect(await resumedAt()).toEqual(longAgo);

    await act(id, 'resume');
    expect((await resumedAt())?.getTime()).toBeGreaterThan(longAgo.getTime());
  });

  it('keep the circuit state while paused, and close it on resume', async () => {
    const id = await createDestination(app.db);
    await openCircuit(id);

    expect((await act(id, 'pause')).circuit.state).toBe('open');
    const resumed = await act(id, 'resume');

    expect(resumed.circuit).toMatchObject({
      state: 'closed',
      consecutiveFailures: 0,
      nextProbeAt: null,
    });
  });

  it('appear in the destination list, without secrets', async () => {
    const id = await createDestination(app.db);
    await act(id, 'pause');

    const list = await app.admin('GET', '/destinations');

    const found = (list.body as Destination[]).find((destination) => destination.id === id);
    expect(found?.circuit.pausedAt).not.toBeNull();
    expect(list.text).not.toContain('not-used');
    expect(list.text).not.toContain('signingSecret');
  });

  it.each(['pause', 'resume'])(
    "%s needs the admin key and cannot reach another workspace's destination",
    async (action) => {
      const other = await createWorkspace(app.db);
      const theirs = await createDestination(app.db, other);
      await openCircuit(theirs);
      const read = async () =>
        (
          await app.db
            .select()
            .from(destinationCircuits)
            .where(eq(destinationCircuits.destinationId, theirs))
        )[0];
      const before = await read();

      for (const id of [theirs, randomUUID()]) {
        expect((await app.admin('POST', `/destinations/${id}/${action}`)).status).toBe(404);
      }
      expect(
        (await app.admin('POST', `/destinations/${theirs}/${action}`, undefined, null)).status,
      ).toBe(401);
      expect((await app.admin('POST', `/destinations/1/${action}`)).status).toBe(400);
      expect(await read()).toEqual(before);
    },
  );

  // The deliveries are past the age limit, as after a long pause. The worker's sweeper
  // expires overdue deliveries before it offers any, so they must not count as overdue.
  it('stop a real worker until resumed, then send even what waited over 72 hours', async () => {
    const receiver = await startReceiver();
    const sourceId = await createSource(app.db);
    const destinationId = await createDestination(app.db);
    await app.db
      .update(destinations)
      .set({
        url: receiver.url,
        signingSecretEncrypted: encryptSecret('hlsec_pause', app.config.secretEncryptionKey, {
          table: 'destinations',
          column: 'signing_secret_encrypted',
          rowId: destinationId,
        }),
      })
      .where(eq(destinations.id, destinationId));
    await act(destinationId, 'pause');
    const ids: string[] = [];
    for (let i = 0; i < 8; i++) {
      ids.push(await createDelivery(app.db, { sourceId, destinationId }));
    }
    const rows = () => app.db.select().from(deliveries).where(inArray(deliveries.id, ids));
    await app.db
      .update(deliveries)
      .set({ createdAt: sql`now() - interval '100 hours'` })
      .where(inArray(deliveries.id, ids));
    const worker = startDeliveryRuntime(
      loadConfig({
        DATABASE_URL: app.config.databaseUrl,
        REDIS_URL: testRedisUrl(),
        QUEUE_PREFIX: app.config.queuePrefix,
        SECRET_ENCRYPTION_KEY: app.config.secretEncryptionKey.toString('base64'),
        PUBLIC_BASE_URL: app.config.publicBaseUrl,
        NODE_ENV: 'test',
        DELIVERY_ALLOWED_PRIVATE_TARGETS: receiver.target,
        SWEEP_INTERVAL_MS: '50',
      }),
    );

    try {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      expect(receiver.requests).toEqual([]);
      expect((await rows()).map((row) => [row.status, row.attemptCount])).toEqual(
        Array(8).fill(['pending', 0]),
      );
      expect(
        await app.db
          .select()
          .from(deliveryAttempts)
          .where(inArray(deliveryAttempts.deliveryId, ids)),
      ).toEqual([]);

      await act(destinationId, 'resume');
      const end = Date.now() + 30_000;
      while ((await rows()).some((row) => row.status !== 'delivered') && Date.now() < end) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }

      expect((await rows()).map((row) => [row.status, row.attemptCount])).toEqual(
        Array(8).fill(['delivered', 1]),
      );
      expect(receiver.requests).toHaveLength(8);
    } finally {
      await worker.stop();
      await receiver.close();
    }
  }, 60_000);
});
