import type { Database } from '@hookline/db';
import type { DeliveryJob, DeliveryQueue } from '@hookline/queue';
import { decryptSecret } from '@hookline/shared/secrets';
import { HOOKLINE_HEADERS, signHooklineRequest } from '@hookline/shared/signatures';
import type { Config } from '../config.js';
import { DESTINATION_LIMIT } from './breaker-policy.js';
import {
  type AttemptResult,
  claimDelivery,
  type ClaimedDelivery,
  finishFailure,
  finishSuccess,
} from './delivery-store.js';
import {
  isSuccessStatus,
  MAX_ATTEMPTS,
  parseRetryAfterMs,
  RETRY_AFTER_STATUSES,
  retryDelayMs,
} from './retry-policy.js';
import { findOffers } from './offers.js';
import { safePost } from './safe-post.js';
import { enqueueOffers } from './sweeper.js';

/** Added to a retry's delay, so that the job does not arrive before it is due. */
const ENQUEUE_MARGIN_MS = 500;

const FORWARDED_HEADERS = [
  'content-type',
  'x-github-event',
  'x-github-delivery',
  'x-github-hook-id',
];

export interface DeliveryContext {
  db: Database;
  queue: DeliveryQueue;
  config: Config;
  /** Aborted when a shutdown stops waiting for requests. */
  shutdown: AbortSignal;
  /** The jitter source. Tests replace it. */
  random: () => number;
  log: (message: string) => void;
}

export async function processDelivery(context: DeliveryContext, job: DeliveryJob): Promise<void> {
  const destinationId = await attemptDelivery(context, job);
  if (destinationId !== undefined) await followUp(context, destinationId);
}

/**
 * Enqueues what the destination now has room for. Without this, a backlog behind the
 * per-destination limit would move only once per sweep. It fills every free slot, so a
 * slot lost to a collapsed or failed add is taken up again by the next attempt.
 */
async function followUp(context: DeliveryContext, destinationId: string): Promise<void> {
  // A worker that is stopping leaves the rest to the ones that stay.
  if (context.shutdown.aborted) return;
  const offers = await findOffers(context.db, { limit: DESTINATION_LIMIT, destinationId });
  await enqueueOffers(context.queue, offers);
}

/** Returns the destination if an attempt ended or a slot may have opened. */
async function attemptDelivery(
  context: DeliveryContext,
  job: DeliveryJob,
): Promise<string | undefined> {
  const { db, queue, config } = context;
  const claim = await claimDelivery(db, job.deliveryId, job.attemptCount, {
    leaseMs: config.leaseMs,
    maxAttempts: MAX_ATTEMPTS,
  });
  if (claim.kind === 'skipped') return undefined;
  if (claim.kind === 'exhausted') {
    context.log(`Delivery ${job.deliveryId} is dead`);
    return claim.destinationId;
  }

  const { deliveryId, attemptNumber } = claim.delivery;
  const { result, retryAfter } = await send(context, claim.delivery);

  if (result.outcome === 'success') {
    await finishSuccess(db, deliveryId, attemptNumber, result);
    return claim.delivery.destination.id;
  }

  const response =
    result.responseStatus === undefined ? undefined : { status: result.responseStatus, retryAfter };
  const effect = await finishFailure(
    db,
    deliveryId,
    attemptNumber,
    result,
    result.outcome === 'aborted'
      ? 'release'
      : {
          delayMs: retryDelayMs(claim.delivery.cycleAttempt, response, { random: context.random }),
          maxAttempts: MAX_ATTEMPTS,
          // Also lengthens the wait before the destination is probed.
          retryAfterMs:
            response && RETRY_AFTER_STATUSES.has(response.status)
              ? parseRetryAfterMs(retryAfter, new Date())
              : undefined,
        },
  );

  if (effect.kind === 'dead') context.log(`Delivery ${deliveryId} is dead`);
  // After the commit. If this is lost, the sweeper finds the delivery when it is due.
  // An interrupted attempt is left to the sweeper of a worker that is staying up.
  if (effect.kind === 'retry' && result.outcome !== 'aborted') {
    await queue.enqueue(
      { deliveryId, attemptCount: effect.attemptCount },
      effect.delayMs + ENQUEUE_MARGIN_MS,
    );
  }
  return claim.delivery.destination.id;
}

async function send(
  context: DeliveryContext,
  delivery: ClaimedDelivery,
): Promise<{ result: AttemptResult; retryAfter?: string | undefined }> {
  const started = Date.now();
  const durationMs = () => Date.now() - started;

  let headers: Record<string, string>;
  try {
    headers = outboundHeaders(context.config, delivery);
  } catch (error) {
    // For example, a secret that cannot be decrypted. The message holds no secret.
    const message = error instanceof Error ? `${error.name}: ${error.message}` : 'Unknown error';
    context.log(`Could not prepare delivery ${delivery.deliveryId}: ${message}`);
    return { result: { outcome: 'internal_error', error: message, durationMs: durationMs() } };
  }

  const response = await safePost({
    url: delivery.destination.url,
    headers,
    body: delivery.event.rawBody,
    policy: context.config.targetPolicy,
    timeoutMs: context.config.timeoutMs,
    signal: context.shutdown,
  });

  if (response.kind === 'failure') {
    return {
      result: {
        outcome: response.outcome,
        error: response.error,
        resolvedAddress: response.resolvedAddress,
        durationMs: durationMs(),
      },
    };
  }
  return {
    result: {
      outcome: isSuccessStatus(response.status) ? 'success' : 'http_error',
      responseStatus: response.status,
      responseSnippet: response.snippet,
      resolvedAddress: response.resolvedAddress,
      durationMs: durationMs(),
    },
    retryAfter: response.retryAfter,
  };
}

function outboundHeaders(config: Config, delivery: ClaimedDelivery): Record<string, string> {
  const { deliveryId, destination, event } = delivery;
  const secret = decryptSecret(destination.signingSecretEncrypted, config.secretEncryptionKey, {
    table: 'destinations',
    column: 'signing_secret_encrypted',
    rowId: destination.id,
  });
  const timestamp = String(Math.floor(Date.now() / 1000));

  const forwarded: Record<string, string> = {};
  for (const name of FORWARDED_HEADERS) {
    const value = event.headers[name];
    if (typeof value === 'string') forwarded[name] = value;
  }

  return {
    ...forwarded,
    'user-agent': 'Hookline/1',
    [HOOKLINE_HEADERS.deliveryId]: deliveryId,
    [HOOKLINE_HEADERS.timestamp]: timestamp,
    [HOOKLINE_HEADERS.signature]: signHooklineRequest({
      rawBody: event.rawBody,
      deliveryId,
      timestamp,
      secret,
    }),
    [HOOKLINE_HEADERS.eventType]: headerSafe(event.eventType),
  };
}

/** The event type comes from the provider's body, so it may not be a legal header. */
const headerSafe = (value: string) =>
  /^[\x20-\x7e]*$/.test(value) ? value : encodeURIComponent(value.toWellFormed());
