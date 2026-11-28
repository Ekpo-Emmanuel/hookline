/**
 * Every read that a page makes. Each goes through `read`, which requires a session, so
 * that no data can be fetched without one even if a page forgot to check.
 */
import 'server-only';
import * as contract from '@hookline/shared/api';
import type { z } from 'zod';
import { apiAccess } from './api-access';
import { apiGet, type Result } from './api-client';
import { requireSession } from './auth';
import { type BodyView, bodyView } from './untrusted';
import { isId } from './query';

async function read<T extends z.ZodType>(
  path: string,
  schema: T,
  query?: URLSearchParams,
): Promise<Result<z.infer<T>>> {
  await requireSession();
  const access = await apiAccess();
  if (!access.ok) {
    const problem =
      access.problem === 'unauthorized' || access.problem === 'rate-limited'
        ? access.problem
        : 'unreachable';
    return { ok: false, problem };
  }
  return apiGet(access.config, path, schema, query);
}

/**
 * An ID from the address bar becomes part of the API path, so only a UUID is allowed:
 * anything else could point the request, with the user's token, at another endpoint.
 */
async function readOne<T extends z.ZodType>(
  collection: 'deliveries' | 'events',
  id: string,
  schema: T,
  query?: URLSearchParams,
): Promise<Result<z.infer<T>>> {
  await requireSession();
  if (!isId(id)) return { ok: false, problem: 'not-found' };
  return read(`/${collection}/${id}`, schema, query);
}

export const getApiKeys = () => read('/api-keys', contract.apiKeyListSchema);
export const getSources = () => read('/sources', contract.sourceListSchema);
export const getDestinations = () => read('/destinations', contract.destinationListSchema);
export const getRoutes = () => read('/routes', contract.routeListSchema);
export const getStats = () => read('/deliveries/stats', contract.deliveryStatsSchema);

export const getDeliveries = (query: URLSearchParams) =>
  read('/deliveries', contract.deliveryPageSchema, query);

export const getEvents = (query: URLSearchParams) =>
  read('/events', contract.eventPageSchema, query);

export const getDelivery = (id: string, query: URLSearchParams) =>
  readOne('deliveries', id, contract.deliveryDetailSchema, query);

export type EventView = Omit<contract.EventDetail, 'rawBodyBase64'> & { body: BodyView };

/** The body is cut here, so the rest of the app never holds more of it than it shows. */
export async function getEvent(id: string): Promise<Result<EventView>> {
  const result = await readOne('events', id, contract.eventDetailSchema);
  if (!result.ok) return result;
  const { rawBodyBase64, ...event } = result.data;
  return { ok: true, data: { ...event, body: bodyView(rawBodyBase64) } };
}
