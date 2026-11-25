import { sql } from 'drizzle-orm';
import { check, index, jsonb, pgTable, text, unique, uuid } from 'drizzle-orm/pg-core';
import { bytea, createdAt, primaryId } from './columns.js';
import { sources } from './sources.js';

export const events = pgTable(
  'events',
  {
    id: primaryId(),
    sourceId: uuid()
      .notNull()
      .references(() => sources.id),
    providerEventId: text().notNull(),
    eventType: text().notNull(),
    /** The request body exactly as received. Never re-serialize it. */
    rawBody: bytea().notNull(),
    headers: jsonb().$type<Record<string, string | string[]>>().notNull(),
    receivedAt: createdAt(),
  },
  (table) => [
    // Dedupe: a provider redelivery of the same event is dropped.
    unique('events_source_id_provider_event_id_unique').on(table.sourceId, table.providerEventId),
    check('events_provider_event_id_not_empty', sql`${table.providerEventId} <> ''`),
    // The event list, newest first.
    index('events_received_at_id_index').on(table.receivedAt, table.id),
    // A rare event type, in the event list and as a delivery filter.
    index('events_event_type_received_at_id_index').on(table.eventType, table.receivedAt, table.id),
  ],
);
