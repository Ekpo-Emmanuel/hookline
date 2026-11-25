/**
 * Marks pending deliveries dead once they are past the age limit, counted from the latest
 * of creation, replay and the lifting of their destination's pause. It depends on no
 * attempt: a delivery expires however it has been waiting. A paused destination's
 * deliveries are left alone.
 */
import { type Database, deliveryAttempts } from '@hookline/db';
import { and, inArray, isNull, sql } from 'drizzle-orm';
import { EXPIRY_MS } from './breaker-policy.js';

/** The most one pass expires, so that its transaction stays short. */
export const EXPIRY_BATCH_SIZE = 500;

/** Returns how many deliveries expired. A full batch means there may be more. */
export function expireOverdue(db: Database, limit = EXPIRY_BATCH_SIZE): Promise<number> {
  const cutoff = sql`now() - make_interval(secs => ${EXPIRY_MS / 1000}::double precision)`;

  return db.transaction(
    async (tx) => {
      // - A delivery with a live lease has an attempt out, so it is left until that ends.
      // - Locked rows are skipped: another worker's pass or a claim has them.
      // - A pause that commits while this runs may be seen only by the next pass.
      // The created_at condition is implied by the one on coalesce, because a replay
      // is later than creation. It lets the pending index skip young deliveries.
      const { rows } = await tx.execute<{ id: string }>(sql`
        WITH picked AS MATERIALIZED (
          SELECT d.id
          FROM deliveries d
          JOIN destination_circuits c ON c.destination_id = d.destination_id
          WHERE d.status = 'pending'
            AND d.created_at < ${cutoff}
            AND coalesce(d.replayed_at, d.created_at) < ${cutoff}
            AND (d.locked_until IS NULL OR d.locked_until <= now())
            AND c.paused_at IS NULL
            AND (c.resumed_at IS NULL OR c.resumed_at < ${cutoff})
          ORDER BY d.created_at, d.id
          LIMIT ${limit}::int
          FOR UPDATE OF d SKIP LOCKED
        )
        UPDATE deliveries x
        SET status = 'dead', dead_at = now(), dead_reason = 'expired',
            next_attempt_at = NULL, locked_until = NULL
        FROM picked
        WHERE x.id = picked.id
        RETURNING x.id`);
      if (rows.length === 0) return 0;

      // Closes attempts that never reported. An attempt left unfinished could report
      // after a replay, and the fence would accept it.
      await tx
        .update(deliveryAttempts)
        .set({
          outcome: 'abandoned',
          finishedAt: sql`now()`,
          error: 'The delivery expired without a result',
        })
        .where(
          and(
            inArray(
              deliveryAttempts.deliveryId,
              rows.map((row) => row.id),
            ),
            isNull(deliveryAttempts.outcome),
          ),
        );
      return rows.length;
    },
    { isolationLevel: 'read committed' },
  );
}
