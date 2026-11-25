/**
 * Which deliveries are worth enqueueing now, asked separately for each destination, so
 * that one destination's backlog cannot crowd out the others. It reads without locks:
 * an offer may be out of date, and the claim is what decides.
 */
import type { Database } from '@hookline/db';
import { sql } from 'drizzle-orm';
import { DESTINATION_LIMIT } from './breaker-policy.js';

export interface Offer extends Record<string, unknown> {
  deliveryId: string;
  attemptCount: number;
}

/**
 * Per destination, the oldest due deliveries, as many as it has free slots: none while
 * paused, one probe when an open circuit's wait is over or a probe has expired. Across
 * destinations, the oldest `limit` of those.
 */
export async function findOffers(
  db: Database,
  {
    limit,
    destinationId,
    destinationLimit = DESTINATION_LIMIT,
  }: { limit: number; destinationId?: string; destinationLimit?: number },
): Promise<Offer[]> {
  const only =
    destinationId === undefined ? sql`` : sql`AND c.destination_id = ${destinationId}::uuid`;
  const { rows } = await db.execute<Offer>(sql`
    SELECT x.id AS "deliveryId", x.attempt_count AS "attemptCount"
    FROM destination_circuits c
    CROSS JOIN LATERAL (
      SELECT d.id, d.attempt_count, d.next_attempt_at
      FROM deliveries d
      WHERE d.destination_id = c.destination_id
        AND d.status = 'pending'
        AND d.next_attempt_at <= now()
        AND (d.locked_until IS NULL OR d.locked_until <= now())
      ORDER BY d.next_attempt_at
      LIMIT CASE
        WHEN c.state = 'closed' THEN greatest(${destinationLimit}::int - (
          SELECT count(*) FROM deliveries l
          WHERE l.destination_id = c.destination_id
            AND l.status = 'pending'
            AND l.next_attempt_at > now()
            AND l.locked_until > now()
        ), 0)
        WHEN c.state = 'open' AND c.next_probe_at <= now() THEN 1
        WHEN c.state = 'half_open' AND c.probe_expires_at <= now() THEN 1
        ELSE 0
      END
    ) x
    WHERE c.paused_at IS NULL ${only}
    ORDER BY x.next_attempt_at
    LIMIT ${limit}::int`);
  return rows;
}
