/**
 * The state changes of a delivery. Postgres is the source of truth, and every time
 * comes from its clock.
 *
 * `attempt_count` counts attempts started and only goes up. A failure is applied only
 * while the count is still the worker's own AND its attempt row is still unfinished.
 * The count alone is not enough: a delivery that was marked dead and then replayed
 * keeps its count, while the attempt that was still out has been marked abandoned.
 *
 * Every transaction locks the delivery row first, then the destination's circuit row,
 * then attempt rows, so that transactions cannot deadlock. A claim also takes its
 * workspace's lock, after its delivery row and before the circuit row. Nothing that
 * holds a circuit row asks for that lock.
 */
import {
  type attemptOutcome,
  type Database,
  deliveries,
  deliveryAttempts,
  destinations,
  events,
} from '@hookline/db';
import { and, count, eq, gt, isNull, lte, ne, or, sql } from 'drizzle-orm';
import { DESTINATION_LIMIT, evidenceOf, WORKSPACE_LIMIT } from './breaker-policy.js';
import {
  admission,
  fromNow,
  lockCircuit,
  recordFailure,
  recordSuccess,
  startProbe,
  type Transaction,
} from './circuit.js';

export type AttemptOutcome = (typeof attemptOutcome.enumValues)[number];

export interface AttemptResult {
  outcome: AttemptOutcome;
  responseStatus?: number | undefined;
  responseSnippet?: string | undefined;
  error?: string | undefined;
  resolvedAddress?: string | undefined;
  durationMs: number;
}

export interface ClaimedDelivery {
  deliveryId: string;
  /** The delivery's attempt_count: identifies the attempt. */
  attemptNumber: number;
  /** The position within the current retry budget, from 1. Drives backoff. */
  cycleAttempt: number;
  isProbe: boolean;
  destination: { id: string; url: string; signingSecretEncrypted: string };
  event: { eventType: string; rawBody: Buffer; headers: Record<string, string | string[]> };
}

export type Claim =
  | { kind: 'claimed'; delivery: ClaimedDelivery }
  /** The last allowed attempt never reported back, so the delivery is now dead. */
  | { kind: 'exhausted'; destinationId: string }
  /**
   * Not now: stale, not yet due, leased, finished or unknown, or the destination is
   * paused, its circuit is open, or it is at its limit. No attempt is used.
   */
  | { kind: 'skipped' };

/** Attempts started in the current retry budget. */
const cycleAttempts = (row: { attemptCount: number; attemptBudgetBase: number }) =>
  row.attemptCount - row.attemptBudgetBase;

const markedDead = {
  status: 'dead' as const,
  deadAt: sql`now()`,
  deadReason: 'attempts_exhausted' as const,
  nextAttemptAt: null,
  lockedUntil: null,
};

const isDue = (deliveryId: string, expectedCount: number) =>
  and(
    eq(deliveries.id, deliveryId),
    eq(deliveries.attemptCount, expectedCount),
    eq(deliveries.status, 'pending'),
    lte(deliveries.nextAttemptAt, sql`now()`),
    or(isNull(deliveries.lockedUntil), lte(deliveries.lockedUntil, sql`now()`)),
  );

/**
 * Closes attempts that a worker started and never finished. Returns how many of them
 * were probes.
 */
async function abandonUnfinished(tx: Transaction, deliveryId: string): Promise<number> {
  const abandoned = await tx
    .update(deliveryAttempts)
    .set({
      outcome: 'abandoned',
      finishedAt: sql`now()`,
      error: 'The lease expired without a result',
    })
    .where(and(eq(deliveryAttempts.deliveryId, deliveryId), isNull(deliveryAttempts.outcome)))
    .returning({ isProbe: deliveryAttempts.isProbe });
  return abandoned.filter((attempt) => attempt.isProbe).length;
}

/**
 * The time now, read once for a statement. A bare clock_timestamp() is volatile, so
 * Postgres cannot search an index with it: it would read the whole backlog and filter.
 */
const clockNow = sql`(SELECT clock_timestamp())`;

/**
 * Unexpired leases of one destination. A lease also moves next_attempt_at into the
 * future, so the index skips the whole backlog of due deliveries.
 */
async function leasesInUse(tx: Transaction, destinationId: string): Promise<number> {
  const [row] = await tx
    .select({ total: count() })
    .from(deliveries)
    .where(
      and(
        eq(deliveries.destinationId, destinationId),
        eq(deliveries.status, 'pending'),
        gt(deliveries.nextAttemptAt, clockNow),
        gt(deliveries.lockedUntil, clockNow),
      ),
    );
  return row?.total ?? 0;
}

/**
 * Unexpired leases of all of a workspace's destinations, counted one destination at a
 * time so that each uses its index: as a plain join, Postgres scanned the whole table
 * when the backlog was large.
 */
async function workspaceLeasesInUse(tx: Transaction, workspaceId: string): Promise<number> {
  const { rows } = await tx.execute<{ total: number }>(sql`
    SELECT coalesce(sum(u.n), 0)::int AS total
    FROM destinations w
    CROSS JOIN LATERAL (
      SELECT count(*) AS n FROM deliveries l
      WHERE l.destination_id = w.id
        AND l.status = 'pending'
        AND l.next_attempt_at > ${clockNow}
        AND l.locked_until > ${clockNow}
    ) u
    WHERE w.workspace_id = ${workspaceId}::uuid`);
  return rows[0]?.total ?? 0;
}

/** How long a claim waits for its workspace's turn. Measured: see CLAUDE.md. */
export const WORKSPACE_LOCK_WAIT_MS = 250;

/** Postgres's `lock_not_available`, which Drizzle wraps. */
const isLockTimeout = (error: unknown) =>
  error instanceof Error && (error.cause as { code?: unknown } | undefined)?.code === '55P03';

/**
 * Takes the lease and records the new attempt in one transaction. It locks the delivery
 * row, so that of two workers the second waits, rechecks the conditions and finds
 * nothing. Then it locks the destination's circuit row, which makes the probe election
 * and the concurrency limit exact.
 */
export function claimDelivery(
  db: Database,
  deliveryId: string,
  expectedCount: number,
  {
    leaseMs,
    maxAttempts,
    destinationLimit = DESTINATION_LIMIT,
    workspaceLimit = WORKSPACE_LIMIT,
  }: {
    leaseMs: number;
    maxAttempts: number;
    destinationLimit?: number;
    workspaceLimit?: number;
  },
): Promise<Claim> {
  const claimed = db.transaction(
    async (tx): Promise<Claim> => {
      const [row] = await tx
        .select()
        .from(deliveries)
        .where(isDue(deliveryId, expectedCount))
        .for('update');
      if (!row) return { kind: 'skipped' };
      // Probes too: a workspace at its limit holds no more of the workers.
      // Looked at without the lock first, so that a full workspace's jobs are dropped
      // without waiting. Under it, the count is exact.
      const full = async () => (await workspaceLeasesInUse(tx, row.workspaceId)) >= workspaceLimit;
      if (await full()) return { kind: 'skipped' };
      // A job that has waited this long gives up its place in the worker: its delivery
      // stays due, and is offered again. The limit is for this lock only.
      await tx.execute(sql.raw(`SET LOCAL lock_timeout = ${String(WORKSPACE_LOCK_WAIT_MS)}`));
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${row.workspaceId}, 1))`);
      await tx.execute(sql`SET LOCAL lock_timeout TO DEFAULT`);
      if (await full()) return { kind: 'skipped' };

      const locked = await lockCircuit(tx, row.destinationId);
      const admitted = admission(locked);
      if (admitted === 'refused') return { kind: 'skipped' };
      // A probe is the only request a half-open circuit allows, so it needs no count.
      if (admitted === 'normal' && (await leasesInUse(tx, row.destinationId)) >= destinationLimit) {
        return { kind: 'skipped' };
      }

      // A probe that never reported does not use up the retry budget either.
      const abandonedProbes = await abandonUnfinished(tx, deliveryId);
      const budgetBase = row.attemptBudgetBase + abandonedProbes;

      if (row.attemptCount - budgetBase >= maxAttempts) {
        await tx
          .update(deliveries)
          .set({ ...markedDead, attemptBudgetBase: budgetBase })
          .where(eq(deliveries.id, deliveryId));
        return { kind: 'exhausted', destinationId: row.destinationId };
      }

      const attemptNumber = row.attemptCount + 1;
      const isProbe = admitted === 'probe';
      await tx
        .update(deliveries)
        .set({
          attemptCount: attemptNumber,
          attemptBudgetBase: budgetBase,
          lockedUntil: fromNow(leaseMs),
          // So that the sweeper's due query skips leased deliveries.
          nextAttemptAt: fromNow(leaseMs),
        })
        .where(eq(deliveries.id, deliveryId));
      await tx.insert(deliveryAttempts).values({ deliveryId, attemptNumber, isProbe });
      if (isProbe) {
        await startProbe(tx, locked.circuit, { deliveryId, attemptNumber, leaseMs });
      }

      const [details] = await tx
        .select({
          destination: {
            id: destinations.id,
            url: destinations.url,
            signingSecretEncrypted: destinations.signingSecretEncrypted,
          },
          event: {
            eventType: events.eventType,
            rawBody: events.rawBody,
            headers: events.headers,
          },
        })
        .from(deliveries)
        .innerJoin(events, eq(events.id, deliveries.eventId))
        .innerJoin(destinations, eq(destinations.id, deliveries.destinationId))
        .where(eq(deliveries.id, deliveryId));
      if (!details) throw new Error('A claimed delivery has no event or destination');

      return {
        kind: 'claimed',
        delivery: {
          deliveryId,
          attemptNumber,
          cycleAttempt: cycleAttempts({
            attemptCount: attemptNumber,
            attemptBudgetBase: budgetBase,
          }),
          isProbe,
          ...details,
        },
      };
    },
    // Each statement must see what earlier lock holders committed.
    { isolationLevel: 'read committed' },
  );
  return claimed.catch((error: unknown): Claim => {
    // Rolled back as a whole, so nothing was written and no attempt was used.
    if (isLockTimeout(error)) return { kind: 'skipped' };
    throw error;
  });
}

const lockDelivery = (tx: Transaction, deliveryId: string) =>
  tx
    .select({
      id: deliveries.id,
      destinationId: deliveries.destinationId,
      attemptCount: deliveries.attemptCount,
      attemptBudgetBase: deliveries.attemptBudgetBase,
    })
    .from(deliveries)
    .where(eq(deliveries.id, deliveryId))
    .for('update');

const attemptValues = (result: AttemptResult) => ({
  outcome: result.outcome,
  finishedAt: sql`now()`,
  responseStatus: result.responseStatus ?? null,
  responseSnippet: result.responseSnippet ?? null,
  error: result.error ?? null,
  resolvedAddress: result.resolvedAddress ?? null,
  durationMs: result.durationMs,
});

const thisAttempt = (deliveryId: string, attemptNumber: number) =>
  and(
    eq(deliveryAttempts.deliveryId, deliveryId),
    eq(deliveryAttempts.attemptNumber, attemptNumber),
  );

/**
 * A success counts even if the lease was lost: the destination did accept the
 * delivery. So it is not fenced by attempt_count.
 */
export function finishSuccess(
  db: Database,
  deliveryId: string,
  attemptNumber: number,
  result: AttemptResult,
): Promise<void> {
  return db.transaction(async (tx) => {
    const [locked] = await lockDelivery(tx, deliveryId);
    if (!locked) return;
    // A success is evidence about the destination even when it arrives late.
    await recordSuccess(tx, locked.destinationId);
    await tx
      .update(deliveries)
      .set({
        status: 'delivered',
        deliveredAt: sql`now()`,
        // A late success can arrive after the delivery was marked dead.
        deadAt: null,
        deadReason: null,
        nextAttemptAt: null,
        lockedUntil: null,
      })
      .where(and(eq(deliveries.id, deliveryId), ne(deliveries.status, 'delivered')));
    // May correct an attempt that was already marked abandoned.
    await tx
      .update(deliveryAttempts)
      .set(attemptValues(result))
      .where(
        and(
          thisAttempt(deliveryId, attemptNumber),
          or(isNull(deliveryAttempts.outcome), eq(deliveryAttempts.outcome, 'abandoned')),
        ),
      );
  });
}

export type FailureEffect =
  | { kind: 'retry'; attemptCount: number; delayMs: number }
  | { kind: 'dead' }
  /** A newer claim or a success came first, so the delivery is left alone. */
  | { kind: 'stale' };

/**
 * Records a failed attempt, releases the lease and updates the destination's circuit.
 * The delivery is scheduled `delayMs` from now, or marked dead if that was the last
 * attempt. With `release`, the attempt was interrupted: the delivery is made due now,
 * and never marked dead here.
 *
 * A probe that fails does not use up the retry budget, so that waiting for a broken
 * destination cannot exhaust a delivery. The age limit is applied separately, by
 * `expireOverdue`. A neutral answer closes the circuit and is an ordinary failed attempt.
 */
export function finishFailure(
  db: Database,
  deliveryId: string,
  attemptNumber: number,
  result: AttemptResult,
  next: { delayMs: number; maxAttempts: number; retryAfterMs?: number | undefined } | 'release',
): Promise<FailureEffect> {
  return db.transaction(async (tx): Promise<FailureEffect> => {
    const [locked] = await lockDelivery(tx, deliveryId);
    if (!locked) return { kind: 'stale' };
    const delayMs = next === 'release' ? 0 : next.delayMs;

    // The fence, part one: only an attempt that is still unfinished may report.
    const [reported] = await tx
      .update(deliveryAttempts)
      .set(attemptValues(result))
      .where(and(thisAttempt(deliveryId, attemptNumber), isNull(deliveryAttempts.outcome)))
      .returning({ isProbe: deliveryAttempts.isProbe });
    if (!reported) return { kind: 'stale' };

    const evidence = evidenceOf(result.outcome, result.responseStatus);
    const failedProbe = reported.isProbe && evidence !== 'neutral';
    const budgetBase = locked.attemptBudgetBase + (failedProbe ? 1 : 0);

    const exhausted =
      next !== 'release' && !failedProbe && attemptNumber - budgetBase >= next.maxAttempts;

    // Part two: nothing newer has happened to the delivery. The attempt row above is
    // kept either way, as the record of what happened.
    if (locked.attemptCount !== attemptNumber) return { kind: 'stale' };
    const applied = await tx
      .update(deliveries)
      .set({
        attemptBudgetBase: budgetBase,
        ...(exhausted ? markedDead : { nextAttemptAt: fromNow(delayMs), lockedUntil: null }),
      })
      .where(and(eq(deliveries.id, deliveryId), eq(deliveries.status, 'pending')))
      .returning({ id: deliveries.id });
    if (applied.length === 0) return { kind: 'stale' };

    // Only a result that the fence accepted says anything about the destination.
    await recordFailure(tx, locked.destinationId, {
      deliveryId,
      attemptNumber,
      evidence,
      retryAfterMs: next === 'release' ? undefined : next.retryAfterMs,
    });

    return exhausted ? { kind: 'dead' } : { kind: 'retry', attemptCount: attemptNumber, delayMs };
  });
}
