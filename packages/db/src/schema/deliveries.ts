import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, primaryId, timestamptz } from './columns.js';
import { destinations } from './destinations.js';
import { events } from './events.js';

export const deadReason = pgEnum('dead_reason', [
  'attempts_exhausted',
  /** Reserved for the circuit breaker's age limit. */
  'expired',
]);

/** The dead-letter queue is the set of deliveries with status `dead`. */
export const deliveryStatus = pgEnum('delivery_status', ['pending', 'delivered', 'dead']);

export const deliveries = pgTable(
  'deliveries',
  {
    /** Also the BullMQ jobId, and sent with every outbound request. */
    id: primaryId(),
    /** The workspace of both the event and the destination. */
    workspaceId: uuid().notNull(),
    eventId: uuid().notNull(),
    destinationId: uuid().notNull(),
    status: deliveryStatus().notNull().default('pending'),
    /** Attempts started over the delivery's whole life. It never goes down. */
    attemptCount: integer().notNull().default(0),
    /**
     * Where the current retry budget starts: attempts in this cycle are
     * attempt_count - attempt_budget_base. A replay moves it to attempt_count.
     */
    attemptBudgetBase: integer().notNull().default(0),
    replayCount: integer().notNull().default(0),
    replayedAt: timestamptz(),
    deadAt: timestamptz(),
    deadReason: deadReason(),
    nextAttemptAt: timestamptz().defaultNow(),
    /** A worker's claim. It expires, so a crashed worker cannot strand a delivery. */
    lockedUntil: timestamptz(),
    deliveredAt: timestamptz(),
    createdAt: createdAt(),
  },
  (table) => [
    // Both include workspace_id, so a delivery cannot pair an event and a destination of
    // different workspaces.
    foreignKey({
      name: 'deliveries_event_same_workspace_fk',
      columns: [table.workspaceId, table.eventId],
      foreignColumns: [events.workspaceId, events.id],
    }),
    foreignKey({
      name: 'deliveries_destination_same_workspace_fk',
      columns: [table.workspaceId, table.destinationId],
      foreignColumns: [destinations.workspaceId, destinations.id],
    }),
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
    check(
      'deliveries_dead_at_matches_status',
      sql`(${table.status} = 'dead') = (${table.deadAt} IS NOT NULL)`,
    ),
    check(
      'deliveries_dead_reason_matches_dead_at',
      sql`(${table.deadReason} IS NULL) = (${table.deadAt} IS NULL)`,
    ),
    check(
      'deliveries_attempt_budget_base_in_range',
      sql`${table.attemptBudgetBase} >= 0 AND ${table.attemptBudgetBase} <= ${table.attemptCount}`,
    ),
    check('deliveries_replay_count_not_negative', sql`${table.replayCount} >= 0`),
    // The sweeper takes each destination's due deliveries separately, and claims count
    // one destination's leases. A leased delivery has next_attempt_at in the future.
    index('deliveries_pending_destination_due_index')
      .on(table.destinationId, table.nextAttemptAt)
      .where(sql`${table.status} = 'pending'`),
    // The indexes below were each added for a read query that measured over 50 ms on
    // 600,000 rows. Every one adds to the cost of writing a delivery.
    // A workspace's list, newest first, and filters on creation time.
    index('deliveries_workspace_id_created_at_id_index').on(
      table.workspaceId,
      table.createdAt,
      table.id,
    ),
    // One destination's deliveries. Also serves the destination foreign key.
    index('deliveries_destination_id_created_at_id_index').on(
      table.destinationId,
      table.createdAt,
      table.id,
    ),
    // A workspace's dead-letter queue by time of death.
    index('deliveries_workspace_id_dead_at_id_index')
      .on(table.workspaceId, table.deadAt, table.id)
      .where(sql`${table.status} = 'dead'`),
    // status=pending, whose rows can all be old.
    index('deliveries_pending_created_at_id_index')
      .on(table.createdAt, table.id)
      .where(sql`${table.status} = 'pending'`),
  ],
);
