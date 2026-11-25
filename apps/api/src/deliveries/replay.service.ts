/**
 * Replay makes a dead delivery pending again with a new retry budget. attempt_count is
 * never reset: the budget starts at the current count, and the next job ID is
 * `<deliveryId>_<attemptCount>`, which no attempt has used.
 *
 * The delivery keeps its ID, so a destination that already recorded it will skip it.
 */
import { type Database, deliveries, destinations, events, sources } from '@hookline/db';
import { ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import { and, asc, count, eq, lt, sql } from 'drizzle-orm';
import { DATABASE } from '../database.module.js';
import { exactTime } from '../pagination.js';
import { DeliveryQueueService } from '../queue.module.js';
import { DeliveriesService } from './deliveries.service.js';
import { type DeliveryFilter, filterConditions, inWorkspace } from './delivery-filter.js';

export const DEFAULT_BULK_LIMIT = 100;
export const MAX_BULK_LIMIT = 1000;
const ENQUEUE_BATCH = 100;

const replayed = {
  status: 'pending' as const,
  deadAt: null,
  deadReason: null,
  nextAttemptAt: sql`now()`,
  lockedUntil: null,
  attemptBudgetBase: sql`${deliveries.attemptCount}`,
  replayCount: sql`${deliveries.replayCount} + 1`,
  replayedAt: sql`now()`,
};

interface Replayed {
  id: string;
  attemptCount: number;
}

@Injectable()
export class ReplayService {
  private readonly logger = new Logger(ReplayService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly deliveriesService: DeliveriesService,
    private readonly deliveryQueue: DeliveryQueueService,
  ) {}

  /**
   * Of any number of concurrent requests, one changes the row: the others wait for it,
   * see that the delivery is no longer dead, and get 409. `expectedAttemptCount` also
   * refuses a late retry of an old request, after the delivery has run and died again.
   */
  async replayOne(workspaceId: string, deliveryId: string, expectedAttemptCount?: number) {
    // 404 for a delivery that does not exist in this workspace.
    const found = await this.deliveriesService.find(workspaceId, deliveryId);

    const [row] = await this.db
      .update(deliveries)
      .set(replayed)
      .where(
        and(
          eq(deliveries.id, found.id),
          eq(deliveries.status, 'dead'),
          expectedAttemptCount === undefined
            ? undefined
            : eq(deliveries.attemptCount, expectedAttemptCount),
        ),
      )
      .returning({ id: deliveries.id, attemptCount: deliveries.attemptCount });
    if (!row) {
      throw new ConflictException(
        expectedAttemptCount === undefined
          ? 'Only a dead delivery can be replayed'
          : 'The delivery is not dead with that attempt count',
      );
    }

    await this.enqueue([row]);
    return this.deliveriesService.find(workspaceId, row.id);
  }

  /**
   * Replays up to `limit` dead deliveries that match, oldest death first. Only those
   * that died before `deadBefore` are matched. Send the returned value with each
   * following request, so that a delivery that dies again is not replayed again.
   */
  async replayMany(
    workspaceId: string,
    request: {
      filter: DeliveryFilter;
      limit: number;
      deadBefore?: string | undefined;
      dryRun: boolean;
    },
  ) {
    const deadBefore = await this.cutoff(request.deadBefore);
    const matching = and(
      ...inWorkspace(workspaceId),
      ...filterConditions({ ...request.filter, status: 'dead' }),
      lt(deliveries.deadAt, sql`${deadBefore}::timestamptz`),
    );

    if (request.dryRun) {
      return { dryRun: true, deadBefore, matched: await this.countMatching(matching) };
    }

    const rows = await this.db.transaction(
      async (tx) => {
        // Locked rows are skipped, so concurrent requests take different deliveries and
        // do not wait for each other.
        const picked = tx
          .$with('picked')
          .as(
            tx
              .select({ id: deliveries.id })
              .from(deliveries)
              .innerJoin(events, eq(events.id, deliveries.eventId))
              .innerJoin(sources, eq(sources.id, events.sourceId))
              .innerJoin(destinations, eq(destinations.id, deliveries.destinationId))
              .where(matching)
              .orderBy(asc(deliveries.deadAt), asc(deliveries.id))
              .limit(request.limit)
              .for('update', { of: deliveries, skipLocked: true }),
          );
        return tx
          .with(picked)
          .update(deliveries)
          .set(replayed)
          .from(picked)
          .where(eq(deliveries.id, picked.id))
          .returning({ id: deliveries.id, attemptCount: deliveries.attemptCount });
      },
      { isolationLevel: 'read committed' },
    );

    await this.enqueue(rows);
    return {
      dryRun: false,
      deadBefore,
      replayed: rows.length,
      // Counts rows that another request holds locked too, so it can be true briefly.
      hasMore: (await this.countMatching(matching, 1)) > 0,
    };
  }

  /** The requested cutoff, but never later than now, as an exact database time. */
  private async cutoff(requested: string | undefined): Promise<string> {
    const value = sql`LEAST(COALESCE(${requested ?? null}::timestamptz, now()), now())`;
    const { rows } = await this.db.execute<{ cutoff: string }>(
      sql`SELECT ${exactTime(value)} AS cutoff`,
    );
    const [row] = rows;
    if (!row) throw new Error('Expected a cutoff time');
    return row.cutoff;
  }

  private async countMatching(matching: ReturnType<typeof and>, atMost?: number) {
    const found = this.db
      .select({ id: deliveries.id })
      .from(deliveries)
      .innerJoin(events, eq(events.id, deliveries.eventId))
      .innerJoin(sources, eq(sources.id, events.sourceId))
      .innerJoin(destinations, eq(destinations.id, deliveries.destinationId))
      .where(matching);
    const subquery = (atMost === undefined ? found : found.limit(atMost)).as('matching');
    const [row] = await this.db.select({ total: count() }).from(subquery);
    return row?.total ?? 0;
  }

  /** After the commit, and best effort: the sweeper finds whatever was not queued. */
  private async enqueue(rows: Replayed[]): Promise<void> {
    let missed = 0;
    for (let start = 0; start < rows.length; start += ENQUEUE_BATCH) {
      const results = await Promise.all(
        rows
          .slice(start, start + ENQUEUE_BATCH)
          .map(({ id, attemptCount }) =>
            this.deliveryQueue.queue.enqueue({ deliveryId: id, attemptCount }),
          ),
      );
      const failed = results.filter((queued) => !queued).length;
      missed += failed;
      // Redis is not taking jobs, so do not spend a timeout on every remaining batch.
      if (failed === results.length) {
        missed += Math.max(0, rows.length - start - ENQUEUE_BATCH);
        break;
      }
    }
    if (missed > 0) {
      this.logger.warn(`Left ${String(missed)} replayed deliveries for the sweeper to enqueue`);
    }
  }
}
