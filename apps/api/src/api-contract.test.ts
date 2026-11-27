/**
 * Real responses against the schemas that the dashboard reads them with. Parsing drops
 * fields that a schema does not name, so comparing the result with the response also
 * catches a field that was added to the API alone.
 */
import { signDashboardToken } from '@hookline/shared/dashboard-token';
import { attemptOutcome, circuitState, deadReason, deliveryAttempts } from '@hookline/db';
import { DEFAULT_WORKSPACE_ID } from '@hookline/db';
import { deliveryStatus, destinationCircuits, sourceProvider } from '@hookline/db';
import * as contract from '@hookline/shared/api';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { startTestApp } from './test-app.js';
import {
  addMember,
  createDelivery,
  createDestination,
  createSource,
  createUser,
} from './testing/seed.js';

let app: Awaited<ReturnType<typeof startTestApp>>;
let deliveryId: string;
let eventId: string;

beforeAll(async () => {
  app = await startTestApp();
  const sourceId = await createSource(app.db);
  const destinationId = await createDestination(app.db);
  const route = await app.call('POST', '/routes', { sourceId, destinationId });
  expect(route.status, route.text).toBe(201);
  // An open and paused circuit, so that its times are not all null.
  await app.db
    .update(destinationCircuits)
    .set({
      state: 'open',
      openedAt: sql`now()`,
      cooldownMs: 30_000,
      nextProbeAt: sql`now()`,
      pausedAt: sql`now()`,
      consecutiveFailures: 5,
    })
    .where(eq(destinationCircuits.destinationId, destinationId));

  // Two of each, so that a page of one has a cursor.
  await createDelivery(app.db, { sourceId, destinationId, status: 'delivered' });
  deliveryId = await createDelivery(app.db, {
    sourceId,
    destinationId,
    status: 'dead',
    attemptCount: 2,
  });
  await app.db.insert(deliveryAttempts).values([
    { deliveryId, attemptNumber: 1 },
    {
      deliveryId,
      attemptNumber: 2,
      isProbe: true,
      finishedAt: sql`now()`,
      outcome: 'http_error',
      responseStatus: 500,
      responseSnippet: 'no',
      error: 'failed',
      resolvedAddress: '203.0.113.1',
      durationMs: 12,
    },
  ]);
  const delivery = await app.call('GET', `/deliveries/${deliveryId}`);
  eventId = (delivery.body as { eventId: string }).eventId;
});

afterAll(async () => {
  await app.stop();
});

async function expectMatch(path: string, schema: z.ZodType) {
  const response = await app.call('GET', path);
  expect(response.status, response.text).toBe(200);
  expect(schema.parse(response.body)).toEqual(response.body);
  return response.body;
}

describe('the read responses match the schemas', () => {
  it.each([
    ['/sources', contract.sourceListSchema],
    ['/destinations', contract.destinationListSchema],
    ['/routes', contract.routeListSchema],
    ['/deliveries/stats', contract.deliveryStatsSchema],
  ])('%s', async (path, schema) => {
    await expectMatch(path, schema);
  });

  it.each([
    ['/deliveries?limit=1', contract.deliveryPageSchema],
    ['/deliveries?status=dead&sort=died', contract.deliveryPageSchema],
    ['/events?limit=1', contract.eventPageSchema],
  ])('%s, with rows', async (path, schema) => {
    const body = (await expectMatch(path, schema)) as { items: unknown[] };

    expect(body.items).toHaveLength(1);
  });

  it('a delivery with a finished and an unfinished attempt', async () => {
    const body = await expectMatch(`/deliveries/${deliveryId}`, contract.deliveryDetailSchema);

    expect((body as { attempts: { items: unknown[] } }).attempts.items).toHaveLength(2);
  });

  it('an event with its headers, body and deliveries', async () => {
    await expectMatch(`/events/${eventId}`, contract.eventDetailSchema);
  });

  it('and so do the answers to writes', async () => {
    const check = async (
      method: string,
      path: string,
      status: number,
      schema: z.ZodType,
      body?: unknown,
    ) => {
      const response = await app.call(method, path, body);
      expect(response.status, response.text).toBe(status);
      expect(schema.parse(response.body)).toEqual(response.body);
      return response.body as { id: string; deadBefore: string };
    };

    const source = await check('POST', '/sources', 201, contract.createdSourceSchema, {
      name: 'written',
      provider: 'github',
    });
    const destination = await check(
      'POST',
      '/destinations',
      201,
      contract.createdDestinationSchema,
      { name: 'written', url: 'https://example.com/hook' },
    );
    await check('POST', '/routes', 201, contract.routeSchema, {
      sourceId: source.id,
      destinationId: destination.id,
    });
    for (const action of ['pause', 'resume']) {
      await check(
        'POST',
        `/destinations/${destination.id}/${action}`,
        200,
        contract.destinationSchema,
      );
    }

    const pair = { sourceId: source.id, destinationId: destination.id };
    await createDelivery(app.db, { ...pair, status: 'dead' });
    await createDelivery(app.db, { ...pair, status: 'dead' });
    const filter = { destinationId: destination.id };
    const preview = await check('POST', '/deliveries/replay', 200, contract.replayPreviewSchema, {
      filter,
      dryRun: true,
    });
    await check('POST', '/deliveries/replay', 200, contract.replayBatchSchema, {
      filter,
      deadBefore: preview.deadBefore,
      limit: 1,
    });
    const dead = await createDelivery(app.db, { ...pair, status: 'dead' });
    await check('POST', `/deliveries/${dead}/replay`, 200, contract.replayedDeliverySchema, {
      expectedAttemptCount: 0,
    });
  });

  it('and so do the API keys, which only a user can create or revoke', async () => {
    const userId = await createUser(app.db);
    await addMember(app.db, DEFAULT_WORKSPACE_ID, userId);
    const asUser = async (method: string, path: string, body?: unknown) =>
      app.call(
        method,
        path,
        body,
        `Bearer ${await signDashboardToken(app.dashboardPrivateKey, {
          purpose: 'management',
          userId,
          workspaceId: DEFAULT_WORKSPACE_ID,
        })}`,
      );

    const created = await asUser('POST', '/api-keys', { name: 'written' });
    expect(created.status, created.text).toBe(201);
    expect(contract.createdApiKeySchema.parse(created.body)).toEqual(created.body);
    const { id } = created.body as { id: string };
    const revoked = await asUser('POST', `/api-keys/${id}/revoke`);
    expect(revoked.status, revoked.text).toBe(200);
    expect(contract.apiKeySchema.parse(revoked.body)).toEqual(revoked.body);
    // The list holds a revoked key made by a user, and one made by the command.
    await expectMatch('/api-keys', contract.apiKeyListSchema);
  });

  it('with the same values as the database enums', () => {
    expect(contract.PROVIDERS).toEqual(sourceProvider.enumValues);
    expect(contract.DELIVERY_STATUSES).toEqual(deliveryStatus.enumValues);
    expect(contract.DEAD_REASONS).toEqual(deadReason.enumValues);
    expect(contract.CIRCUIT_STATES).toEqual(circuitState.enumValues);
    expect(contract.ATTEMPT_OUTCOMES).toEqual(attemptOutcome.enumValues);
  });
});
