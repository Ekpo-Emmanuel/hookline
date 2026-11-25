/**
 * The state changes of a delivery. Postgres is the source of truth, and every time
 * comes from its clock.
 *
 * `attempt_count` counts attempts started and only goes up. A failure is applied only
 * while the count is still the worker's own AND its attempt row is still unfinished.
 * The count alone is not enough: a delivery that was marked dead and then replayed
 * keeps its count, while the attempt that was still out has been marked abandoned.
 *
 * Every transaction locks the delivery row before it touches attempt rows, so that a
 * stale worker and a new claim cannot deadlock.
 */
import {
  type attemptOutcome,
  type Database,
  deliveries,
  deliveryAttempts,
  destinations,
  events,
} from '@hookline/db';
import { and, asc, eq, gte, isNull, lt, lte, ne, or, sql } from 'drizzle-orm';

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
  destination: { id: string; url: string; signingSecretEncrypted: string };
  event: { eventType: string; rawBody: Buffer; headers: Record<string, string | string[]> };
}

export type Claim =
  | { kind: 'claimed'; delivery: ClaimedDelivery }
  /** The last allowed attempt never reported back, so the delivery is now dead. */
  | { kind: 'exhausted' }
  /** Not this job's turn: stale, not yet due, leased, finished or unknown. */
  | { kind: 'skipped' };

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

const fromNow = (milliseconds: number) =>
  sql`now() + make_interval(secs => ${milliseconds / 1000}::double precision)`;

const isDue = (deliveryId: string, expectedCount: number) =>
  and(
    eq(deliveries.id, deliveryId),
    eq(deliveries.attemptCount, expectedCount),
    eq(deliveries.status, 'pending'),
    lte(deliveries.nextAttemptAt, sql`now()`),
    or(isNull(deliveries.lockedUntil), lte(deliveries.lockedUntil, sql`now()`)),
  );

/** Attempts started in the current retry budget. */
const cycleAttempts = sql<number>`${deliveries.attemptCount} - ${deliveries.attemptBudgetBase}`;

const markedDead = {
  status: 'dead' as const,
  deadAt: sql`now()`,
  deadReason: 'attempts_exhausted' as const,
  nextAttemptAt: null,
  lockedUntil: null,
};

/** Closes attempts that a worker started and never finished. */
async function abandonUnfinished(tx: Transaction, deliveryId: string): Promise<void> {
  await tx
    .update(deliveryAttempts)
    .set({
      outcome: 'abandoned',
      finishedAt: sql`now()`,
      error: 'The lease expired without a result',
    })
    .where(and(eq(deliveryAttempts.deliveryId, deliveryId), isNull(deliveryAttempts.outcome)));
}

/**
 * Takes the lease and records the new attempt in one transaction. The UPDATE is the
 * claim: of two workers, the second waits, rechecks the conditions and changes nothing.
 */
export function claimDelivery(
  db: Database,
  deliveryId: string,
  expectedCount: number,
  { leaseMs, maxAttempts }: { leaseMs: number; maxAttempts: number },
): Promise<Claim> {
  return db.transaction(
    async (tx): Promise<Claim> => {
      const [claimed] = await tx
        .update(deliveries)
        .set({
          attemptCount: sql`${deliveries.attemptCount} + 1`,
          lockedUntil: fromNow(leaseMs),
          // So that the sweeper's due query skips leased deliveries.
          nextAttemptAt: fromNow(leaseMs),
        })
        .where(and(isDue(deliveryId, expectedCount), lt(cycleAttempts, maxAttempts)))
        .returning();

      if (!claimed) {
        const exhausted = await tx
          .update(deliveries)
          .set(markedDead)
          .where(and(isDue(deliveryId, expectedCount), gte(cycleAttempts, maxAttempts)))
          .returning({ id: deliveries.id });
        if (exhausted.length === 0) return { kind: 'skipped' };
        await abandonUnfinished(tx, deliveryId);
        return { kind: 'exhausted' };
      }

      await abandonUnfinished(tx, deliveryId);
      await tx.insert(deliveryAttempts).values({ deliveryId, attemptNumber: claimed.attemptCount });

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
          attemptNumber: claimed.attemptCount,
          cycleAttempt: claimed.attemptCount - claimed.attemptBudgetBase,
          ...details,
        },
      };
    },
    // The second of two concurrent claims relies on this level.
    { isolationLevel: 'read committed' },
  );
}

const lockDelivery = (tx: Transaction, deliveryId: string) =>
  tx
    .select({ id: deliveries.id, attemptBudgetBase: deliveries.attemptBudgetBase })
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
    await lockDelivery(tx, deliveryId);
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
 * Records a failed attempt and releases the lease. The delivery is scheduled `delayMs`
 * from now, or marked dead if that was the last attempt. With `release`, the attempt
 * was interrupted: the delivery is made due now, and never marked dead here.
 */
export function finishFailure(
  db: Database,
  deliveryId: string,
  attemptNumber: number,
  result: AttemptResult,
  next: { delayMs: number; maxAttempts: number } | 'release',
): Promise<FailureEffect> {
  return db.transaction(async (tx): Promise<FailureEffect> => {
    const [locked] = await lockDelivery(tx, deliveryId);
    if (!locked) return { kind: 'stale' };

    const dead = next !== 'release' && attemptNumber - locked.attemptBudgetBase >= next.maxAttempts;
    const delayMs = next === 'release' ? 0 : next.delayMs;
    // The fence, part one: only an attempt that is still unfinished may report.
    const reported = await tx
      .update(deliveryAttempts)
      .set(attemptValues(result))
      .where(and(thisAttempt(deliveryId, attemptNumber), isNull(deliveryAttempts.outcome)))
      .returning({ id: deliveryAttempts.id });
    if (reported.length === 0) return { kind: 'stale' };

    // Part two: nothing newer has happened to the delivery. The attempt row above is
    // kept either way, as the record of what happened.
    const applied = await tx
      .update(deliveries)
      .set(dead ? markedDead : { nextAttemptAt: fromNow(delayMs), lockedUntil: null })
      .where(
        and(
          eq(deliveries.id, deliveryId),
          eq(deliveries.attemptCount, attemptNumber),
          eq(deliveries.status, 'pending'),
        ),
      )
      .returning({ id: deliveries.id });

    if (applied.length === 0) return { kind: 'stale' };
    return dead ? { kind: 'dead' } : { kind: 'retry', attemptCount: attemptNumber, delayMs };
  });
}

/** Pending deliveries that are due and not leased, oldest first. */
export function findDueDeliveries(db: Database, limit: number) {
  return db
    .select({ deliveryId: deliveries.id, attemptCount: deliveries.attemptCount })
    .from(deliveries)
    .where(
      and(
        eq(deliveries.status, 'pending'),
        lte(deliveries.nextAttemptAt, sql`now()`),
        or(isNull(deliveries.lockedUntil), lte(deliveries.lockedUntil, sql`now()`)),
      ),
    )
    .orderBy(asc(deliveries.nextAttemptAt))
    .limit(limit);
}
