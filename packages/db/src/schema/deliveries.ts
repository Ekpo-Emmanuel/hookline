import { sql } from 'drizzle-orm';
import { check, index, integer, pgEnum, pgTable, unique, uuid } from 'drizzle-orm/pg-core';
import { createdAt, primaryId, timestamptz } from './columns.js';
import { destinations } from './destinations.js';
import { events } from './events.js';

/** The dead-letter queue is the set of deliveries with status `dead`. */
export const deliveryStatus = pgEnum('delivery_status', ['pending', 'delivered', 'dead']);

export const deliveries = pgTable(
  'deliveries',
  {
    /** Also the BullMQ jobId, and sent with every outbound request. */
    id: primaryId(),
    eventId: uuid()
      .notNull()
      .references(() => events.id),
    destinationId: uuid()
      .notNull()
      .references(() => destinations.id),
    status: deliveryStatus().notNull().default('pending'),
    attemptCount: integer().notNull().default(0),
    nextAttemptAt: timestamptz().defaultNow(),
    /** A worker's claim. It expires, so a crashed worker cannot strand a delivery. */
    lockedUntil: timestamptz(),
    deliveredAt: timestamptz(),
    createdAt: createdAt(),
  },
  (table) => [
    unique('deliveries_event_id_destination_id_unique').on(table.eventId, table.destinationId),
    // A pending delivery without a due time would be invisible to the sweeper.
    check(
      'deliveries_pending_has_next_attempt_at',
      sql`${table.status} <> 'pending' OR ${table.nextAttemptAt} IS NOT NULL`,
    ),
    check(
      'deliveries_delivered_at_matches_status',
      sql`(${table.status} = 'delivered') = (${table.deliveredAt} IS NOT NULL)`,
    ),
    check('deliveries_attempt_count_not_negative', sql`${table.attemptCount} >= 0`),
    // What the sweeper scans.
    index('deliveries_due_index')
      .on(table.nextAttemptAt)
      .where(sql`${table.status} = 'pending'`),
    index().on(table.destinationId),
  ],
);
