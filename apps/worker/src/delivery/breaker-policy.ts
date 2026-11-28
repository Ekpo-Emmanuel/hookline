/** The circuit breaker's numbers and rules. Pure functions. */
import type { attemptOutcome } from '@hookline/db';

/** Counted failures in a row that open the circuit. */
export const FAILURE_THRESHOLD = 5;
/** A longer gap since the last counted failure starts a new count. */
export const FAILURE_GAP_MS = 10 * 60 * 1000;
export const BASE_COOLDOWN_MS = 30 * 1000;
export const MAX_COOLDOWN_MS = 10 * 60 * 1000;
/** A pending delivery this old, counted from creation, replay or resume, expires. */
export const EXPIRY_MS = 72 * 60 * 60 * 1000;
/** Deliveries to one destination that may be in progress at once. */
export const DESTINATION_LIMIT = 5;
/** Deliveries of one workspace that may be in progress at once, over all workers. */
export const WORKSPACE_LIMIT = 10;

type Outcome = (typeof attemptOutcome.enumValues)[number];

/** What an unsuccessful attempt says about the destination. */
export type Evidence =
  /** The destination is failing. */
  | 'counted'
  /** It answered, and the complaint may be about this one payload. */
  | 'neutral'
  /** Nothing was learned: the fault or interruption was on Hookline's side. */
  | 'none';

const PAYLOAD_STATUSES = new Set([400, 413, 415, 422]);

export function evidenceOf(outcome: Outcome, responseStatus: number | undefined): Evidence {
  switch (outcome) {
    case 'timeout':
    case 'connection_error':
    case 'tls_error':
    case 'blocked_address':
      return 'counted';
    case 'http_error':
      return responseStatus !== undefined && PAYLOAD_STATUSES.has(responseStatus)
        ? 'neutral'
        : 'counted';
    default:
      return 'none';
  }
}

/** The first cooldown, then double after each failed probe, up to the maximum. */
export const nextCooldownMs = (previousMs: number | null) =>
  previousMs === null ? BASE_COOLDOWN_MS : Math.min(MAX_COOLDOWN_MS, previousMs * 2);

/** How long to wait before a probe. A Retry-After can only lengthen it. */
export const probeWaitMs = (cooldownMs: number, retryAfterMs: number | undefined) =>
  Math.max(cooldownMs, retryAfterMs ?? 0);
