import { type Database, deliveries, destinations, events, sources } from '@hookline/db';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, desc, eq, gte, lt } from 'drizzle-orm';
import { DATABASE } from '../database.module.js';
import { after, decodeCursor, exactTime, toPage } from '../pagination.js';

const MAX_DELIVERIES_IN_DETAIL = 100;

const summary = {
  id: events.id,
  sourceId: events.sourceId,
  providerEventId: events.providerEventId,
  eventType: events.eventType,
  receivedAt: events.receivedAt,
};

@Injectable()
export class EventsService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** Lists leave out headers and bodies. */
  async list(
    workspaceId: string,
    query: {
      sourceId?: string | undefined;
      eventType?: string | undefined;
      from?: string | undefined;
      to?: string | undefined;
      limit: number;
      cursor?: string | undefined;
    },
  ) {
    const position = decodeCursor('events', query.cursor);
    const rows = await this.db
      .select({ ...summary, cursorTime: exactTime(events.receivedAt) })
      .from(events)
      .innerJoin(sources, eq(sources.id, events.sourceId))
      .where(
        and(
          eq(sources.workspaceId, workspaceId),
          query.sourceId === undefined ? undefined : eq(events.sourceId, query.sourceId),
          query.eventType === undefined ? undefined : eq(events.eventType, query.eventType),
          query.from === undefined ? undefined : gte(events.receivedAt, new Date(query.from)),
          query.to === undefined ? undefined : lt(events.receivedAt, new Date(query.to)),
          position && after(events.receivedAt, events.id, position),
        ),
      )
      .orderBy(desc(events.receivedAt), desc(events.id))
      .limit(query.limit + 1);
    return toPage('events', rows, query.limit);
  }

  /**
   * Includes the headers and the raw body, which may hold sensitive data and the
   * provider's signature.
   */
  async get(workspaceId: string, eventId: string) {
    const [event] = await this.db
      .select({ ...summary, headers: events.headers, rawBody: events.rawBody })
      .from(events)
      .innerJoin(sources, eq(sources.id, events.sourceId))
      .where(and(eq(events.id, eventId), eq(sources.workspaceId, workspaceId)));
    if (!event) throw new NotFoundException('Event not found');

    const found = await this.db
      .select({
        id: deliveries.id,
        destinationId: deliveries.destinationId,
        status: deliveries.status,
        attemptCount: deliveries.attemptCount,
      })
      .from(deliveries)
      .innerJoin(destinations, eq(destinations.id, deliveries.destinationId))
      .where(and(eq(deliveries.eventId, event.id), eq(destinations.workspaceId, workspaceId)))
      .orderBy(asc(deliveries.id))
      .limit(MAX_DELIVERIES_IN_DETAIL + 1);

    const { rawBody, ...rest } = event;
    return {
      ...rest,
      rawBodyBase64: rawBody.toString('base64'),
      rawBodyBytes: rawBody.length,
      deliveries: found.slice(0, MAX_DELIVERIES_IN_DETAIL),
      /** The rest are listed by GET /deliveries. */
      moreDeliveries: found.length > MAX_DELIVERIES_IN_DETAIL,
    };
  }
}
