import { deliveries, destinations, events, sources, deliveryStatus } from '@hookline/db';
import { eq, gte, lt, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { timeField } from '../pagination.js';
import { uuid } from '../validation.js';

/** The filters that lists and bulk replay share. `from` is inclusive, `to` exclusive. */
export const filterFields = {
  destinationId: uuid.optional(),
  sourceId: uuid.optional(),
  eventType: z
    .string()
    .min(1)
    .max(255)
    .refine((value) => !value.includes('\0'), 'must not contain NUL')
    .optional(),
  /** On the delivery's creation time. */
  from: timeField.optional(),
  to: timeField.optional(),
  deadFrom: timeField.optional(),
  deadTo: timeField.optional(),
};

export const statusField = z.enum(deliveryStatus.enumValues).optional();

export type DeliveryFilter = z.output<z.ZodObject<typeof filterFields>> & {
  status?: z.output<typeof statusField>;
};

const asTime = (value: string) => new Date(value);

export function filterConditions(filter: DeliveryFilter): (SQL | undefined)[] {
  const when = <T>(value: T | undefined, condition: (value: T) => SQL) =>
    value === undefined ? undefined : condition(value);
  return [
    when(filter.status, (status) => eq(deliveries.status, status)),
    when(filter.destinationId, (id) => eq(deliveries.destinationId, id)),
    when(filter.sourceId, (id) => eq(events.sourceId, id)),
    when(filter.eventType, (type) => eq(events.eventType, type)),
    when(filter.from, (from) => gte(deliveries.createdAt, asTime(from))),
    when(filter.to, (to) => lt(deliveries.createdAt, asTime(to))),
    when(filter.deadFrom, (from) => gte(deliveries.deadAt, asTime(from))),
    when(filter.deadTo, (to) => lt(deliveries.deadAt, asTime(to))),
  ];
}

/**
 * A delivery belongs to a workspace through its event's source. The database does not
 * stop a delivery from pairing that with another workspace's destination, so both must
 * match. Queries that use this join events, sources and destinations.
 */
export const inWorkspace = (workspaceId: string): SQL[] => [
  eq(sources.workspaceId, workspaceId),
  eq(destinations.workspaceId, workspaceId),
];
