import { randomUUID } from 'node:crypto';
import {
  type Database,
  deliveries,
  deliveryAttempts,
  destinations,
  events,
  sources,
  workspaces,
} from '@hookline/db';
import { encryptSecret } from '@hookline/shared/secrets';
import { asc, eq, sql } from 'drizzle-orm';

export const destinationSecret = 'hlsec_test_destination';

function first<T>(rows: T[]): T {
  const [row] = rows;
  if (!row) throw new Error('Expected a row');
  return row;
}

/**
 * A pending delivery, due now, as ingest creates it. Each is in its own workspace unless
 * one is named, so that no test runs into another's workspace limit.
 */
export async function createDelivery(
  db: Database,
  {
    url = 'https://receiver.example.test/hook',
    encryptionKey,
    rawBody = Buffer.from('{"id":"evt_1"}'),
    eventType = 'invoice.paid',
    headers = { 'content-type': 'application/json' },
    workspaceId,
  }: {
    workspaceId?: string;
    url?: string;
    encryptionKey?: Buffer;
    rawBody?: Buffer;
    eventType?: string;
    headers?: Record<string, string>;
  } = {},
) {
  const owner =
    workspaceId ?? first(await db.insert(workspaces).values({ name: 'test' }).returning()).id;
  const source = first(
    await db
      .insert(sources)
      .values({
        workspaceId: owner,
        name: 'source',
        provider: 'stripe',
        ingestTokenHash: randomUUID(),
      })
      .returning(),
  );
  const event = first(
    await db
      .insert(events)
      .values({
        workspaceId: owner,
        sourceId: source.id,
        providerEventId: randomUUID(),
        eventType,
        rawBody,
        headers,
      })
      .returning(),
  );
  const destinationId = randomUUID();
  await db.insert(destinations).values({
    id: destinationId,
    workspaceId: owner,
    name: 'destination',
    url,
    signingSecretEncrypted: encryptionKey
      ? encryptSecret(destinationSecret, encryptionKey, {
          table: 'destinations',
          column: 'signing_secret_encrypted',
          rowId: destinationId,
        })
      : 'not-used',
  });
  const delivery = { workspaceId: owner, eventId: event.id, destinationId };
  return first(await db.insert(deliveries).values(delivery).returning()).id;
}

export const readDelivery = async (db: Database, deliveryId: string) =>
  first(await db.select().from(deliveries).where(eq(deliveries.id, deliveryId)));

export const readAttempts = (db: Database, deliveryId: string) =>
  db
    .select()
    .from(deliveryAttempts)
    .where(eq(deliveryAttempts.deliveryId, deliveryId))
    .orderBy(asc(deliveryAttempts.attemptNumber));

/** Moves a delivery's due time and lease into the past, instead of waiting. */
export const makeDue = (db: Database, deliveryId: string) =>
  db
    .update(deliveries)
    .set({
      nextAttemptAt: sql`now() - interval '1 second'`,
      lockedUntil: sql`CASE WHEN locked_until IS NULL THEN NULL ELSE now() - interval '1 second' END`,
    })
    .where(eq(deliveries.id, deliveryId));
