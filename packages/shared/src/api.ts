/**
 * What the management API answers. The dashboard validates responses against
 * these, and the API's contract test checks real responses against them. A field that
 * the API adds is dropped by parsing, which that test reports.
 */
import { z } from 'zod';
import {
  PROVIDERS,
  DELIVERY_STATUSES,
  DEAD_REASONS,
  CIRCUIT_STATES,
  ATTEMPT_OUTCOMES,
} from './values.js';

export * from './values.js';

const time = z.iso.datetime();
const count = z.number().int().min(0);

const page = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), nextCursor: z.string().nullable() });

export const sourceSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  provider: z.enum(PROVIDERS),
  hasSigningSecret: z.boolean(),
  createdAt: time,
});

export const destinationSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  url: z.string(),
  createdAt: time,
  circuit: z.object({
    state: z.enum(CIRCUIT_STATES),
    pausedAt: time.nullable(),
    consecutiveFailures: count,
    openedAt: time.nullable(),
    nextProbeAt: time.nullable(),
  }),
});

export const routeSchema = z.object({
  id: z.uuid(),
  sourceId: z.uuid(),
  destinationId: z.uuid(),
  createdAt: time,
});

export const sourceListSchema = z.array(sourceSchema);
export const destinationListSchema = z.array(destinationSchema);
export const routeListSchema = z.array(routeSchema);

const deliverySummary = z.object({
  id: z.uuid(),
  eventId: z.uuid(),
  sourceId: z.uuid(),
  eventType: z.string(),
  destinationId: z.uuid(),
  status: z.enum(DELIVERY_STATUSES),
  attemptCount: count,
  attemptBudgetBase: count,
  replayCount: count,
  createdAt: time,
  nextAttemptAt: time.nullable(),
  deliveredAt: time.nullable(),
  deadAt: time.nullable(),
  deadReason: z.enum(DEAD_REASONS).nullable(),
  replayedAt: time.nullable(),
});

export const attemptSchema = z.object({
  id: z.uuid(),
  attemptNumber: z.number().int().min(1),
  startedAt: time,
  isProbe: z.boolean(),
  finishedAt: time.nullable(),
  outcome: z.enum(ATTEMPT_OUTCOMES).nullable(),
  responseStatus: z.number().int().nullable(),
  responseSnippet: z.string().nullable(),
  error: z.string().nullable(),
  resolvedAddress: z.string().nullable(),
  durationMs: count.nullable(),
});

export const deliveryPageSchema = page(deliverySummary);

export const deliveryDetailSchema = deliverySummary.extend({
  destinationName: z.string(),
  destinationUrl: z.string(),
  attempts: z.object({
    items: z.array(attemptSchema),
    nextBefore: z.number().int().nullable(),
  }),
});

export const deliveryStatsSchema = z.object({
  from: time,
  to: time,
  counts: z.object({ pending: count, delivered: count, dead: count }),
});

const eventSummary = z.object({
  id: z.uuid(),
  sourceId: z.uuid(),
  providerEventId: z.string(),
  eventType: z.string(),
  receivedAt: time,
});

export const eventPageSchema = page(eventSummary);

export const eventDetailSchema = eventSummary.extend({
  headers: z.record(z.string(), z.union([z.string(), z.array(z.string())])),
  rawBodyBase64: z.string(),
  rawBodyBytes: count,
  deliveries: z.array(
    z.object({
      id: z.uuid(),
      destinationId: z.uuid(),
      status: z.enum(DELIVERY_STATUSES),
      attemptCount: count,
    }),
  ),
  moreDeliveries: z.boolean(),
});

export const apiKeySchema = z.object({
  id: z.uuid(),
  name: z.string(),
  /** The key's first 12 characters. */
  displayPrefix: z.string(),
  /** Null for a key made by the local command. */
  createdByName: z.string().nullable(),
  createdAt: time,
  lastUsedAt: time.nullable(),
  revokedAt: time.nullable(),
});

export const apiKeyListSchema = z.array(apiKeySchema);

// Answers to writes.

/** The only response that ever holds an API key. */
export const createdApiKeySchema = apiKeySchema.extend({ key: z.string() });

/** The only response that ever holds the ingest URL. */
export const createdSourceSchema = sourceSchema.extend({ ingestUrl: z.string() });

/** The only response that ever holds the destination's signing secret. */
export const createdDestinationSchema = destinationSchema.extend({ signingSecret: z.string() });

export const replayedDeliverySchema = deliverySummary.extend({
  destinationName: z.string(),
  destinationUrl: z.string(),
});

export const replayPreviewSchema = z.object({
  dryRun: z.literal(true),
  /** Send it back with the replay, so that nothing dying later is included. */
  deadBefore: z.string(),
  matched: count,
});

export const replayBatchSchema = z.object({
  dryRun: z.literal(false),
  deadBefore: z.string(),
  replayed: count,
  hasMore: z.boolean(),
});

export type ApiKey = z.infer<typeof apiKeySchema>;
export type Source = z.infer<typeof sourceSchema>;
export type Destination = z.infer<typeof destinationSchema>;
export type Route = z.infer<typeof routeSchema>;
export type DeliverySummary = z.infer<typeof deliverySummary>;
export type DeliveryDetail = z.infer<typeof deliveryDetailSchema>;
export type Attempt = z.infer<typeof attemptSchema>;
export type DeliveryStats = z.infer<typeof deliveryStatsSchema>;
export type EventSummary = z.infer<typeof eventSummary>;
export type EventDetail = z.infer<typeof eventDetailSchema>;
