import {
  type Database,
  deliveries,
  deliveryAttempts,
  destinations,
  events,
  sources,
} from '@hookline/db';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, count, desc, eq, gte, lt } from 'drizzle-orm';
import { DATABASE } from '../database.module.js';
import { after, decodeCursor, exactTime, toPage } from '../pagination.js';
import { type DeliveryFilter, filterConditions, inWorkspace } from './delivery-filter.js';

export type DeliveryOrder = 'created' | 'died';

const summary = {
  id: deliveries.id,
  eventId: deliveries.eventId,
  sourceId: events.sourceId,
  eventType: events.eventType,
  destinationId: deliveries.destinationId,
  status: deliveries.status,
  attemptCount: deliveries.attemptCount,
  attemptBudgetBase: deliveries.attemptBudgetBase,
  replayCount: deliveries.replayCount,
  createdAt: deliveries.createdAt,
  nextAttemptAt: deliveries.nextAttemptAt,
  deliveredAt: deliveries.deliveredAt,
  deadAt: deliveries.deadAt,
  deadReason: deliveries.deadReason,
  replayedAt: deliveries.replayedAt,
};

@Injectable()
export class DeliveriesService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async list(
    workspaceId: string,
    {
      order,
      limit,
      cursor,
      ...filter
    }: DeliveryFilter & { order: DeliveryOrder; limit: number; cursor?: string | undefined },
  ) {
    const column = order === 'died' ? deliveries.deadAt : deliveries.createdAt;
    const position = decodeCursor(`deliveries:${order}`, cursor);
    const rows = await this.db
      .select({ ...summary, cursorTime: exactTime(column) })
      .from(deliveries)
      .innerJoin(events, eq(events.id, deliveries.eventId))
      .innerJoin(sources, eq(sources.id, events.sourceId))
      .innerJoin(destinations, eq(destinations.id, deliveries.destinationId))
      .where(
        and(
          ...inWorkspace(workspaceId),
          ...filterConditions(filter),
          position && after(column, deliveries.id, position),
        ),
      )
      .orderBy(desc(column), desc(deliveries.id))
      .limit(limit + 1);
    return toPage(`deliveries:${order}`, rows, limit);
  }

  /** One delivery, with a page of its attempts, newest first. */
  async get(
    workspaceId: string,
    deliveryId: string,
    attempts: { limit: number; before?: number | undefined },
  ) {
    const delivery = await this.find(workspaceId, deliveryId);
    const rows = await this.db
      .select()
      .from(deliveryAttempts)
      .where(
        and(
          eq(deliveryAttempts.deliveryId, delivery.id),
          attempts.before === undefined
            ? undefined
            : lt(deliveryAttempts.attemptNumber, attempts.before),
        ),
      )
      .orderBy(desc(deliveryAttempts.attemptNumber))
      .limit(attempts.limit + 1);
    const items = rows.slice(0, attempts.limit).map(({ deliveryId: _id, ...attempt }) => attempt);

    return {
      ...delivery,
      attempts: {
        items,
        /** Pass as `attemptsBefore` for older attempts. */
        nextBefore: rows.length > attempts.limit ? (items.at(-1)?.attemptNumber ?? null) : null,
      },
    };
  }

  async find(workspaceId: string, deliveryId: string) {
    const [delivery] = await this.db
      .select({
        ...summary,
        destinationName: destinations.name,
        destinationUrl: destinations.url,
      })
      .from(deliveries)
      .innerJoin(events, eq(events.id, deliveries.eventId))
      .innerJoin(sources, eq(sources.id, events.sourceId))
      .innerJoin(destinations, eq(destinations.id, deliveries.destinationId))
      .where(and(eq(deliveries.id, deliveryId), ...inWorkspace(workspaceId)));
    if (!delivery) throw new NotFoundException('Delivery not found');
    return delivery;
  }

  /** Counts by status of the deliveries created in the window. Not a backlog total. */
  async stats(
    workspaceId: string,
    { from, to, destinationId }: { from: Date; to: Date; destinationId?: string | undefined },
  ) {
    const rows = await this.db
      .select({ status: deliveries.status, count: count() })
      .from(deliveries)
      .innerJoin(events, eq(events.id, deliveries.eventId))
      .innerJoin(sources, eq(sources.id, events.sourceId))
      .innerJoin(destinations, eq(destinations.id, deliveries.destinationId))
      .where(
        and(
          ...inWorkspace(workspaceId),
          gte(deliveries.createdAt, from),
          lt(deliveries.createdAt, to),
          destinationId === undefined ? undefined : eq(deliveries.destinationId, destinationId),
        ),
      )
      .groupBy(deliveries.status);

    const counts = { pending: 0, delivered: 0, dead: 0 };
    for (const row of rows) counts[row.status] = row.count;
    return { from, to, counts };
  }
}
