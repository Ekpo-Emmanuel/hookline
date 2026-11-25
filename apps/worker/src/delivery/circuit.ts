/**
 * Changes to a destination's circuit. Every function runs inside a transaction that has
 * already locked the delivery row: the lock order is always delivery, then circuit.
 */
import { type Database, destinationCircuits } from '@hookline/db';
import { and, eq, ne, or, gt, sql } from 'drizzle-orm';
import {
  type Evidence,
  FAILURE_GAP_MS,
  FAILURE_THRESHOLD,
  nextCooldownMs,
  probeWaitMs,
} from './breaker-policy.js';

export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
type Circuit = typeof destinationCircuits.$inferSelect;

export const fromNow = (milliseconds: number) =>
  sql`now() + make_interval(secs => ${milliseconds / 1000}::double precision)`;

/** The closed state. It leaves a pause as it is. */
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
 * Locks the circuit until the transaction ends. It also returns whether its times have
 * passed, as the database clock sees them.
 */
export async function lockCircuit(tx: Transaction, destinationId: string) {
  const [circuit] = await tx
    .select({
      circuit: destinationCircuits,
      probeDue: sql<boolean>`coalesce(${destinationCircuits.nextProbeAt} <= clock_timestamp(), false)`,
      probeExpired: sql<boolean>`coalesce(${destinationCircuits.probeExpiresAt} <= clock_timestamp(), false)`,
      failuresAreRecent: sql<boolean>`coalesce(${destinationCircuits.lastFailureAt} > now() - make_interval(secs => ${FAILURE_GAP_MS / 1000}::double precision), false)`,
    })
    .from(destinationCircuits)
    .where(eq(destinationCircuits.destinationId, destinationId))
    // Not FOR UPDATE: inserting a route or delivery must not wait for this.
    .for('no key update');
  if (!circuit) throw new Error('A destination has no circuit row');
  return circuit;
}

/** Whether a claim may go ahead, and whether it would be the probe. */
export function admission({
  circuit,
  probeDue,
  probeExpired,
}: Awaited<ReturnType<typeof lockCircuit>>): 'refused' | 'normal' | 'probe' {
  if (circuit.pausedAt !== null) return 'refused';
  switch (circuit.state) {
    case 'closed':
      return 'normal';
    case 'open':
      return probeDue ? 'probe' : 'refused';
    case 'half_open':
      return probeExpired ? 'probe' : 'refused';
  }
}

const update = (tx: Transaction, destinationId: string, values: Partial<Circuit> | object) =>
  tx
    .update(destinationCircuits)
    .set(values)
    .where(eq(destinationCircuits.destinationId, destinationId));

export async function startProbe(
  tx: Transaction,
  circuit: Circuit,
  probe: { deliveryId: string; attemptNumber: number; leaseMs: number },
): Promise<void> {
  await update(tx, circuit.destinationId, {
    state: 'half_open',
    probeDeliveryId: probe.deliveryId,
    probeAttemptNumber: probe.attemptNumber,
    probeExpiresAt: fromNow(probe.leaseMs),
  });
}

/** Any success closes the circuit, whichever attempt it came from. */
export async function recordSuccess(tx: Transaction, destinationId: string): Promise<void> {
  await tx
    .update(destinationCircuits)
    .set(closedCircuit)
    // A healthy destination is left unlocked, so that its deliveries do not queue here.
    .where(
      and(
        eq(destinationCircuits.destinationId, destinationId),
        or(ne(destinationCircuits.state, 'closed'), gt(destinationCircuits.consecutiveFailures, 0)),
      ),
    );
}

/** Applies an unsuccessful attempt that the fence accepted. */
export async function recordFailure(
  tx: Transaction,
  destinationId: string,
  failure: {
    deliveryId: string;
    attemptNumber: number;
    evidence: Evidence;
    retryAfterMs: number | undefined;
  },
): Promise<void> {
  const locked = await lockCircuit(tx, destinationId);
  const { circuit } = locked;
  const open = (cooldownMs: number, waitMs: number) =>
    update(tx, destinationId, {
      state: 'open',
      cooldownMs,
      nextProbeAt: fromNow(waitMs),
      openedAt: sql`coalesce(${destinationCircuits.openedAt}, now())`,
      probeDeliveryId: null,
      probeAttemptNumber: null,
      probeExpiresAt: null,
    });

  if (circuit.state === 'half_open') {
    const isTheProbe =
      circuit.probeDeliveryId === failure.deliveryId &&
      circuit.probeAttemptNumber === failure.attemptNumber;
    // Only the current probe decides what happens next.
    if (!isTheProbe) return;
    if (failure.evidence === 'neutral') {
      await update(tx, destinationId, closedCircuit);
      return;
    }
    const cooldown =
      failure.evidence === 'counted'
        ? nextCooldownMs(circuit.cooldownMs)
        : (circuit.cooldownMs ?? nextCooldownMs(null));
    await open(cooldown, probeWaitMs(cooldown, failure.retryAfterMs));
    return;
  }

  if (circuit.state !== 'closed' || failure.evidence !== 'counted') return;

  const failures = locked.failuresAreRecent ? circuit.consecutiveFailures + 1 : 1;
  await update(tx, destinationId, { consecutiveFailures: failures, lastFailureAt: sql`now()` });
  if (failures >= FAILURE_THRESHOLD) {
    const cooldown = nextCooldownMs(null);
    await open(cooldown, probeWaitMs(cooldown, failure.retryAfterMs));
  }
}
