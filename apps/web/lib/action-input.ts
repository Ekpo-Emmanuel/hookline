/**
 * What the Server Actions accept. Anyone who can reach the dashboard can post any
 * arguments to an action, so each is checked here. The API checks the values again.
 */
import { PROVIDERS } from '@hookline/shared/api';
import { z } from 'zod';

/** Only a UUID can become part of an API path. */
export const idInput = z.uuid();

export const attemptCountInput = z.number().int().min(0).max(2_147_483_647);

const time = z.iso.datetime({ offset: true });

/** Strict, so that a misspelled condition is refused instead of widening the replay. */
export const replayFilterInput = z
  .strictObject({
    sourceId: idInput.optional(),
    destinationId: idInput.optional(),
    eventType: z.string().min(1).max(255).optional(),
    from: time.optional(),
    to: time.optional(),
  })
  .refine(
    (filter) => Object.values(filter).some((value) => value !== undefined),
    'needs at least one condition',
  );

export type ReplayFilter = z.input<typeof replayFilterInput>;

/** As the API writes it, with microseconds. */
export const deadBeforeInput = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);

const name = z.string().max(500);
const secret = z.string().max(1000);

export const sourceInput = z.strictObject({
  name,
  provider: z.enum(PROVIDERS),
  signingSecret: secret.optional(),
});

export const destinationInput = z.strictObject({ name, url: z.string().max(5000) });

export const routeInput = z.strictObject({ sourceId: idInput, destinationId: idInput });

export const secretInput = z.string().min(1).max(1000);

export type SourceInput = z.input<typeof sourceInput>;
export type DestinationInput = z.input<typeof destinationInput>;
export type RouteInput = z.input<typeof routeInput>;

/** The most that one confirmed bulk replay moves. The API allows no more. */
export const REPLAY_BATCH = 1000;
