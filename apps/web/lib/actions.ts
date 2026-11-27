/**
 * Every change that the dashboard can make. Each action is an endpoint that can be
 * posted to directly, so each one requires a session before anything else, checks its
 * arguments, and returns only what the page needs.
 */
'use server';

import * as contract from '@hookline/shared/api';
import { refresh } from 'next/cache';
import type { z } from 'zod';
import {
  type ApiKeyInput,
  apiKeyInput,
  attemptCountInput,
  deadBeforeInput,
  type DestinationInput,
  destinationInput,
  idInput,
  type ReplayFilter,
  replayFilterInput,
  type RouteInput,
  routeInput,
  secretInput,
  type SourceInput,
  sourceInput,
} from './action-input';
import { apiAccess } from './api-access';
import { apiSend, type WriteResult } from './api-client';
import { REPLAY_BATCH } from './limits';
import { requireSession } from './auth';
import { type ActionResult, failure, invalidInput } from './action-result';

/** One request to the API as the signed-in user. */
async function call<T extends z.ZodType>(
  method: 'POST' | 'PUT' | 'DELETE',
  path: string,
  schema: T | undefined,
  body?: unknown,
): Promise<WriteResult<z.infer<T>>> {
  const access = await apiAccess();
  if (!access.ok) return { ok: false, problem: access.problem, messages: [] };
  return apiSend(access.config, method, path, schema, body);
}

/** A change, after which the page shows the new state. */
async function send<T extends z.ZodType>(
  method: 'POST' | 'PUT' | 'DELETE',
  path: string,
  schema: T | undefined,
  body?: unknown,
) {
  const result = await call(method, path, schema, body);
  // After a refusal or a lost answer too: the page may be showing old state.
  if (result.ok || result.problem !== 'invalid') refresh();
  return result;
}

/** `expectedAttemptCount` refuses the replay if the delivery has run since the page. */
export async function replayDelivery(
  deliveryId: string,
  expectedAttemptCount: number,
): Promise<ActionResult<null>> {
  await requireSession();
  const id = idInput.safeParse(deliveryId);
  const count = attemptCountInput.safeParse(expectedAttemptCount);
  if (!id.success || !count.success) return invalidInput();

  const result = await send(
    'POST',
    `/deliveries/${id.data}/replay`,
    contract.replayedDeliverySchema,
    {
      expectedAttemptCount: count.data,
    },
  );
  return result.ok ? { ok: true, data: null } : failure(result);
}

/** Counts what a replay would move. It changes nothing. */
export async function previewReplay(
  filter: ReplayFilter,
): Promise<ActionResult<{ matched: number; deadBefore: string }>> {
  await requireSession();
  const parsed = replayFilterInput.safeParse(filter);
  if (!parsed.success) return invalidInput();

  const result = await call('POST', '/deliveries/replay', contract.replayPreviewSchema, {
    filter: parsed.data,
    dryRun: true,
  });
  if (!result.ok) return failure(result);
  const { matched, deadBefore } = result.data;
  return { ok: true, data: { matched, deadBefore } };
}

/** `deadBefore` comes from the preview, and is required. */
export async function replayMatching(
  filter: ReplayFilter,
  deadBefore: string,
): Promise<ActionResult<{ replayed: number; hasMore: boolean }>> {
  await requireSession();
  const parsed = replayFilterInput.safeParse(filter);
  const cutoff = deadBeforeInput.safeParse(deadBefore);
  if (!parsed.success || !cutoff.success) return invalidInput();

  const result = await send('POST', '/deliveries/replay', contract.replayBatchSchema, {
    filter: parsed.data,
    deadBefore: cutoff.data,
    limit: REPLAY_BATCH,
  });
  if (!result.ok) return failure(result);
  const { replayed, hasMore } = result.data;
  return { ok: true, data: { replayed, hasMore } };
}

async function setPaused(destinationId: string, action: 'pause' | 'resume') {
  const id = idInput.safeParse(destinationId);
  if (!id.success) return invalidInput();
  const result = await send(
    'POST',
    `/destinations/${id.data}/${action}`,
    contract.destinationSchema,
  );
  return result.ok ? { ok: true as const, data: null } : failure(result);
}

export async function pauseDestination(destinationId: string): Promise<ActionResult<null>> {
  await requireSession();
  return setPaused(destinationId, 'pause');
}

export async function resumeDestination(destinationId: string): Promise<ActionResult<null>> {
  await requireSession();
  return setPaused(destinationId, 'resume');
}

export async function createRoute(input: RouteInput): Promise<ActionResult<null>> {
  await requireSession();
  const parsed = routeInput.safeParse(input);
  if (!parsed.success) return invalidInput();
  const result = await send('POST', '/routes', contract.routeSchema, parsed.data);
  return result.ok ? { ok: true, data: null } : failure(result);
}

export async function deleteRoute(routeId: string): Promise<ActionResult<null>> {
  await requireSession();
  const id = idInput.safeParse(routeId);
  if (!id.success) return invalidInput();
  const result = await send('DELETE', `/routes/${id.data}`, undefined);
  return result.ok ? { ok: true, data: null } : failure(result);
}

/** The key exists only in this result. */
export async function createApiKey(
  input: ApiKeyInput,
): Promise<ActionResult<{ name: string; key: string }>> {
  await requireSession();
  const parsed = apiKeyInput.safeParse(input);
  if (!parsed.success) return invalidInput();
  const result = await send('POST', '/api-keys', contract.createdApiKeySchema, parsed.data);
  if (!result.ok) return failure(result);
  const { name, key } = result.data;
  return { ok: true, data: { name, key } };
}

export async function revokeApiKey(apiKeyId: string): Promise<ActionResult<null>> {
  await requireSession();
  const id = idInput.safeParse(apiKeyId);
  if (!id.success) return invalidInput();
  const result = await send('POST', `/api-keys/${id.data}/revoke`, contract.apiKeySchema);
  return result.ok ? { ok: true, data: null } : failure(result);
}

/** The ingest URL exists only in this result. */
export async function createSource(
  input: SourceInput,
): Promise<ActionResult<{ name: string; ingestUrl: string }>> {
  await requireSession();
  const parsed = sourceInput.safeParse(input);
  if (!parsed.success) return invalidInput();
  const result = await send('POST', '/sources', contract.createdSourceSchema, parsed.data);
  if (!result.ok) return failure(result);
  const { name, ingestUrl } = result.data;
  return { ok: true, data: { name, ingestUrl } };
}

/** The destination's signing secret exists only in this result. */
export async function createDestination(
  input: DestinationInput,
): Promise<ActionResult<{ name: string; signingSecret: string }>> {
  await requireSession();
  const parsed = destinationInput.safeParse(input);
  if (!parsed.success) return invalidInput();
  const result = await send(
    'POST',
    '/destinations',
    contract.createdDestinationSchema,
    parsed.data,
  );
  if (!result.ok) return failure(result);
  const { name, signingSecret } = result.data;
  return { ok: true, data: { name, signingSecret } };
}

export async function setSigningSecret(
  sourceId: string,
  signingSecret: string,
): Promise<ActionResult<null>> {
  await requireSession();
  const id = idInput.safeParse(sourceId);
  const secret = secretInput.safeParse(signingSecret);
  if (!id.success || !secret.success) return invalidInput();
  const result = await send('PUT', `/sources/${id.data}/signing-secret`, undefined, {
    signingSecret: secret.data,
  });
  return result.ok ? { ok: true, data: null } : failure(result);
}
