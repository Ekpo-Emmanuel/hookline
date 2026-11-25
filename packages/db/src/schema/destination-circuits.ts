import { sql } from 'drizzle-orm';
import { check, integer, pgEnum, pgTable, uuid } from 'drizzle-orm/pg-core';
import { timestamptz } from './columns.js';
import { destinations } from './destinations.js';

export const circuitState = pgEnum('circuit_state', ['closed', 'open', 'half_open']);

/** The values of a closed circuit. They leave a pause as it is. */
export const closedCircuit = {
  state: 'closed' as const,
  consecutiveFailures: 0,
  lastFailureAt: null,
  openedAt: null,
  cooldownMs: null,
  nextProbeAt: null,
  probeDeliveryId: null,
  probeAttemptNumber: null,
  probeExpiresAt: null,
};

/**
 * The circuit breaker and pause switch of one destination. A database trigger creates
 * the row with the destination, so every destination has exactly one. Claims lock it,
 * which is also what makes the per-destination concurrency limit exact.
 */
export const destinationCircuits = pgTable(
  'destination_circuits',
  {
    destinationId: uuid()
      .primaryKey()
      .references(() => destinations.id, { onDelete: 'cascade' }),
    state: circuitState().notNull().default('closed'),
    /** Counted failures in a row while closed. */
    consecutiveFailures: integer().notNull().default(0),
    lastFailureAt: timestamptz(),
    openedAt: timestamptz(),
    /** How long the current open period waits before a probe. */
    cooldownMs: integer(),
    nextProbeAt: timestamptz(),
    probeDeliveryId: uuid(),
    probeAttemptNumber: integer(),
    /** When a probe that never reported may be replaced. */
    probeExpiresAt: timestamptz(),
    /** Manual pause. It overrides every state. */
    pausedAt: timestamptz(),
    /** When a pause was last lifted. The age limit of pending deliveries restarts there. */
    resumedAt: timestamptz(),
  },
  (table) => [
    check(
      'destination_circuits_open_has_probe_time',
      sql`${table.state} <> 'open' OR (${table.nextProbeAt} IS NOT NULL AND ${table.cooldownMs} IS NOT NULL)`,
    ),
    check(
      'destination_circuits_half_open_has_probe',
      sql`${table.state} <> 'half_open' OR (${table.probeDeliveryId} IS NOT NULL AND ${table.probeAttemptNumber} IS NOT NULL AND ${table.probeExpiresAt} IS NOT NULL AND ${table.cooldownMs} IS NOT NULL)`,
    ),
    check('destination_circuits_failures_not_negative', sql`${table.consecutiveFailures} >= 0`),
  ],
);
