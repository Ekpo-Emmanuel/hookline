import { sql } from 'drizzle-orm';
import { boolean, check, integer, pgEnum, pgTable, text, unique, uuid } from 'drizzle-orm/pg-core';
import { createdAt, primaryId, timestamptz } from './columns.js';
import { deliveries } from './deliveries.js';

export const attemptOutcome = pgEnum('attempt_outcome', [
  'success',
  'http_error',
  'timeout',
  'connection_error',
  'tls_error',
  'blocked_address',
  'internal_error',
  /** Stopped by a worker shutting down. */
  'aborted',
  /** The worker never recorded a result, for example because it crashed. */
  'abandoned',
]);

export const RESPONSE_SNIPPET_MAX_CHARS = 2048;

/** One row per claim of a delivery. */
export const deliveryAttempts = pgTable(
  'delivery_attempts',
  {
    id: primaryId(),
    deliveryId: uuid()
      .notNull()
      .references(() => deliveries.id),
    /** Equals the delivery's attempt_count at the moment of the claim. */
    attemptNumber: integer().notNull(),
    startedAt: createdAt(),
    /** Sent to test a destination whose circuit was open. */
    isProbe: boolean().notNull().default(false),
    finishedAt: timestamptz(),
    /** Null while the attempt is running. */
    outcome: attemptOutcome(),
    responseStatus: integer(),
    /** The start of the response body. It may contain sensitive data. */
    responseSnippet: text(),
    error: text(),
    resolvedAddress: text(),
    durationMs: integer(),
  },
  (table) => [
    // Also the index for reading a delivery's history.
    unique('delivery_attempts_delivery_id_attempt_number_unique').on(
      table.deliveryId,
      table.attemptNumber,
    ),
    check('delivery_attempts_attempt_number_positive', sql`${table.attemptNumber} > 0`),
    check(
      'delivery_attempts_outcome_matches_finished_at',
      sql`(${table.outcome} IS NULL) = (${table.finishedAt} IS NULL)`,
    ),
    check(
      'delivery_attempts_response_snippet_length',
      sql`char_length(${table.responseSnippet}) <= ${sql.raw(String(RESPONSE_SNIPPET_MAX_CHARS))}`,
    ),
  ],
);
