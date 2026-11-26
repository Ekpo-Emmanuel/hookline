import { sql } from 'drizzle-orm';
import { check, foreignKey, index, jsonb, pgTable, text, unique, uuid } from 'drizzle-orm/pg-core';
import { bytea, createdAt, primaryId } from './columns.js';
import { sources } from './sources.js';

export const events = pgTable(
  'events',
  {
    id: primaryId(),
    /** The source's workspace. Stored here so that reads need no join to scope. */
    workspaceId: uuid().notNull(),
    sourceId: uuid().notNull(),
    providerEventId: text().notNull(),
    eventType: text().notNull(),
    /** The request body exactly as received. Never re-serialize it. */
    rawBody: bytea().notNull(),
    headers: jsonb().$type<Record<string, string | string[]>>().notNull(),
    receivedAt: createdAt(),
  },
  (table) => [
    // Includes workspace_id, so an event cannot be in another workspace than its source.
    foreignKey({
      name: 'events_source_same_workspace_fk',
      columns: [table.workspaceId, table.sourceId],
      foreignColumns: [sources.workspaceId, sources.id],
    }),
    // The target of a composite foreign key on deliveries.
    unique('events_workspace_id_id_unique').on(table.workspaceId, table.id),
    // Dedupe: a provider redelivery of the same event is dropped.
    unique('events_source_id_provider_event_id_unique').on(table.sourceId, table.providerEventId),
    check('events_provider_event_id_not_empty', sql`${table.providerEventId} <> ''`),
    // A workspace's event list, newest first.
    index('events_workspace_id_received_at_id_index').on(
      table.workspaceId,
      table.receivedAt,
      table.id,
    ),
    // A rare event type, in the event list and as a delivery filter.
    index('events_workspace_id_event_type_received_at_id_index').on(
      table.workspaceId,
      table.eventType,
      table.receivedAt,
      table.id,
    ),
  ],
);
