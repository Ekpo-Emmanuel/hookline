import { createHmac, randomUUID } from 'node:crypto';
import { deliveries, events } from '@hookline/db';
import { DELIVERY_QUEUE_NAME, type DeliveryJob } from '@hookline/queue';
import { startStallableRedisProxy, testRedisUrl } from '@hookline/queue/testing';
import { Queue } from 'bullmq';
import { eq } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { describe, expect, it } from 'vitest';
import { startTestApp } from '../test-app.js';

const secret = 'queue-test-secret';
type TestApp = Awaited<ReturnType<typeof startTestApp>>;

async function createSource(app: TestApp, routeCount: number) {
  const source = (
    await app.admin('POST', '/sources', {
      name: 's',
      provider: 'github',
      signingSecret: secret,
    })
  ).body as { id: string; ingestUrl: string };
  for (let index = 0; index < routeCount; index++) {
    const destination = (
      await app.admin('POST', '/destinations', { name: 'd', url: 'https://example.com/hook' })
    ).body as { id: string };
    await app.admin('POST', '/routes', { sourceId: source.id, destinationId: destination.id });
  }
  return { id: source.id, path: new URL(source.ingestUrl).pathname };
}

async function send(app: TestApp, path: string, deliveryHeader: string = randomUUID()) {
  const body = '{}';
  const response = await fetch(`${app.baseUrl}${path}`, {
    method: 'POST',
    headers: {
      'x-github-event': 'push',
      'x-github-delivery': deliveryHeader,
      'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`,
    },
    body,
  });
  return { status: response.status, body: await response.json() };
}

const deliveryIds = async (app: TestApp, sourceId: string) =>
  (
    await app.db
      .select({ id: deliveries.id })
      .from(deliveries)
      .innerJoin(events, eq(events.id, deliveries.eventId))
      .where(eq(events.sourceId, sourceId))
  ).map((row) => row.id);

describe('enqueueing after ingest', () => {
  it('adds one job per delivery, and none for a duplicate', async () => {
    const app = await startTestApp();
    const connection = new Redis(testRedisUrl(), { maxRetriesPerRequest: null });
    const inspector = new Queue<DeliveryJob>(DELIVERY_QUEUE_NAME, {
      connection,
      prefix: app.config.queuePrefix,
    });
    const jobs = async () =>
      (await inspector.getJobs(['waiting', 'delayed'])).map((job) => ({
        id: job.id,
        data: job.data,
        attempts: job.opts.attempts,
        removeOnComplete: job.opts.removeOnComplete,
        removeOnFail: job.opts.removeOnFail,
      }));
    try {
      await app.queueReady();
      const source = await createSource(app, 2);

      expect((await send(app, source.path, 'same')).status).toBe(200);

      const ids = await deliveryIds(app, source.id);
      const expected = ids.map((id) => ({
        id: `${id}_0`,
        data: { deliveryId: id, attemptCount: 0 },
        attempts: 1,
        removeOnComplete: true,
        removeOnFail: true,
      }));
      expect(await jobs()).toHaveLength(2);
      expect(await jobs()).toEqual(expect.arrayContaining(expected));

      // With the queue emptied, a duplicate must not add anything back.
      await inspector.drain(true);
      await send(app, source.path, 'same');
      expect(await jobs()).toEqual([]);
    } finally {
      await inspector.obliterate({ force: true });
      await inspector.close();
      connection.disconnect();
      await app.stop();
    }
  });

  it('still answers 200 quickly and stores everything while Redis is unreachable', async () => {
    const app = await startTestApp({ REDIS_URL: 'redis://127.0.0.1:1' });
    try {
      const source = await createSource(app, 2);
      const started = Date.now();

      const response = await send(app, source.path);

      expect(response).toEqual({ status: 200, body: { received: true, duplicate: false } });
      expect(Date.now() - started).toBeLessThan(1000);
      expect(await deliveryIds(app, source.id)).toHaveLength(2);
    } finally {
      await app.stop();
    }
  });

  it('still answers 200 quickly if a connected Redis stops answering', async () => {
    const proxy = await startStallableRedisProxy(testRedisUrl());
    const app = await startTestApp({ REDIS_URL: proxy.url });
    try {
      await app.queueReady();
      const source = await createSource(app, 3);
      proxy.stall();
      const started = Date.now();

      expect((await send(app, source.path)).status).toBe(200);

      expect(Date.now() - started).toBeLessThan(2000);
      expect(await deliveryIds(app, source.id)).toHaveLength(3);
    } finally {
      await app.stop();
      await proxy.close();
    }
  });
});
