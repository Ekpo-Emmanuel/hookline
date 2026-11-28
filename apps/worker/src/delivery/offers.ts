/**
 * Which deliveries are worth enqueueing now. Each destination is asked separately, so
 * that one destination's backlog cannot crowd out the others, and workspaces take turns,
 * so that one workspace's backlog cannot crowd out the others either. It reads without
 * locks: an offer may be out of date, and the claim is what decides.
 */
import type { Database } from '@hookline/db';
import { sql } from 'drizzle-orm';
import { DESTINATION_LIMIT, WORKSPACE_LIMIT } from './breaker-policy.js';

export interface Offer extends Record<string, unknown> {
  deliveryId: string;
  attemptCount: number;
}

/**
 * Per destination, the oldest due deliveries, as many as it has free slots: none while
 * paused, one probe when an open circuit's wait is over or a probe has expired. A
 * workspace gets no more than it has free slots of its own. The result holds every
 * workspace's first offer before any workspace's second, up to `limit`.
 */
export async function findOffers(
  db: Pick<Database, 'execute'>,
  {
    limit,
    destinationId,
    destinationLimit = DESTINATION_LIMIT,
    workspaceLimit = WORKSPACE_LIMIT,
  }: { limit: number; destinationId?: string; destinationLimit?: number; workspaceLimit?: number },
): Promise<Offer[]> {
  const only =
    destinationId === undefined ? sql`` : sql`AND c.destination_id = ${destinationId}::uuid`;
  // With one destination, only its workspace's use is needed, but all of that.
  const ownWorkspace =
    destinationId === undefined
      ? sql``
      : sql`WHERE w.workspace_id =
          (SELECT workspace_id FROM destinations WHERE id = ${destinationId}::uuid)`;
  const { rows } = await db.execute<Offer>(sql`
    WITH leases AS MATERIALIZED (
      SELECT w.id AS destination_id, w.workspace_id, u.in_use
      FROM destinations w
      CROSS JOIN LATERAL (
        SELECT count(*) AS in_use FROM deliveries l
        WHERE l.destination_id = w.id
          AND l.status = 'pending'
          AND l.next_attempt_at > now()
          AND l.locked_until > now()
      ) u
      ${ownWorkspace}
    ),
    usage AS (
      SELECT workspace_id, sum(in_use)::int AS in_use FROM leases GROUP BY workspace_id
    ),
    candidates AS (
      SELECT x.id, x.attempt_count, x.next_attempt_at, p.workspace_id,
        row_number() OVER (PARTITION BY p.workspace_id ORDER BY x.next_attempt_at, x.id) AS turn
      FROM destination_circuits c
      JOIN leases p ON p.destination_id = c.destination_id
      CROSS JOIN LATERAL (
        SELECT d.id, d.attempt_count, d.next_attempt_at
        FROM deliveries d
        WHERE d.destination_id = c.destination_id
          AND d.status = 'pending'
          AND d.next_attempt_at <= now()
          AND (d.locked_until IS NULL OR d.locked_until <= now())
        ORDER BY d.next_attempt_at
        LIMIT CASE
          WHEN c.state = 'closed' THEN greatest(${destinationLimit}::int - p.in_use, 0)
          WHEN c.state = 'open' AND c.next_probe_at <= now() THEN 1
          WHEN c.state = 'half_open' AND c.probe_expires_at <= now() THEN 1
          ELSE 0
        END
      ) x
      WHERE c.paused_at IS NULL ${only}
    )
    SELECT k.id AS "deliveryId", k.attempt_count AS "attemptCount"
    FROM candidates k
    JOIN usage u ON u.workspace_id = k.workspace_id
    WHERE k.turn <= ${workspaceLimit}::int - u.in_use
    ORDER BY k.turn, k.next_attempt_at
    LIMIT ${limit}::int`);
  return rows;
}
