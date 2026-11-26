/**
 * The filters and cursors that live in the address bar. Only the names listed here are
 * sent to the API. A value that cannot be used is reported instead of dropped, because
 * dropping a filter would show more than was asked for.
 */
import { DELIVERY_STATUSES } from '@hookline/shared/api';
import type { ReplayFilter } from './action-input';

export type SearchParams = Record<string, string | string[] | undefined>;

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isId = (value: string) => ID.test(value);

/** What a datetime-local field sends. The dashboard reads it as UTC. */
const LOCAL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;

type Check = (value: string) => boolean;

const isTime: Check = (value) => {
  if (!LOCAL_TIME.test(value)) return false;
  const parsed = new Date(`${value}Z`);
  // Date accepts days such as 30 February by moving into the next month.
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
};

const EVENT_FIELDS: Record<string, Check> = {
  sourceId: isId,
  eventType: (value) => value.length <= 255 && !value.includes('\0'),
  from: isTime,
  to: isTime,
  cursor: (value) => /^[A-Za-z0-9_-]{1,500}$/.test(value),
};

const DELIVERY_FIELDS: Record<string, Check> = {
  ...EVENT_FIELDS,
  status: (value) => (DELIVERY_STATUSES as readonly string[]).includes(value),
  destinationId: isId,
};

export interface ListQuery {
  /** The usable values, as they appear in the address bar. */
  values: Record<string, string>;
  invalid: string[];
  /** What to send to the API. */
  api: URLSearchParams;
}

function parse(fields: Record<string, Check>, params: SearchParams): ListQuery {
  const values: Record<string, string> = {};
  const invalid: string[] = [];
  const api = new URLSearchParams();
  for (const [name, isValid] of Object.entries(fields)) {
    const value = params[name];
    // A filter form sends its empty fields too.
    if (value === undefined || value === '') continue;
    if (typeof value !== 'string' || !isValid(value)) {
      invalid.push(name);
      continue;
    }
    values[name] = value;
    const isTimeField = name === 'from' || name === 'to';
    api.set(name, isTimeField ? new Date(`${value}Z`).toISOString() : value);
  }
  return { values, invalid, api };
}

export const parseEventQuery = (params: SearchParams) => parse(EVENT_FIELDS, params);

export function parseDeliveryQuery(params: SearchParams): ListQuery {
  const query = parse(DELIVERY_FIELDS, params);
  // The dead-letter queue is ordered by the time of death.
  if (query.values['status'] === 'dead') query.api.set('sort', 'died');
  return query;
}

const REPLAY_FIELDS = ['sourceId', 'destinationId', 'eventType', 'from', 'to'] as const;

/**
 * The bulk replay filter for what the dead-letter queue shows: every condition in the
 * address, so that it replays nothing that the list leaves out. Nothing without a
 * condition, or if any value is unusable.
 */
export function bulkReplayFilter(query: ListQuery): ReplayFilter | undefined {
  if (query.values['status'] !== 'dead' || query.invalid.length > 0) return undefined;
  const filter: Partial<Record<(typeof REPLAY_FIELDS)[number], string>> = {};
  for (const name of REPLAY_FIELDS) {
    const value = query.api.get(name);
    if (value !== null) filter[name] = value;
  }
  return Object.keys(filter).length > 0 ? filter : undefined;
}

export function hrefWith(path: string, values: Record<string, string>): string {
  const search = new URLSearchParams(values).toString();
  return search === '' ? path : `${path}?${search}`;
}

/** The same filters at another position. No cursor means the newest page. */
export function pageHref(path: string, query: ListQuery, cursor?: string): string {
  const { cursor: _current, ...filters } = query.values;
  return hrefWith(path, cursor === undefined ? filters : { ...filters, cursor });
}

export const hasFilters = (query: ListQuery) =>
  Object.keys(query.values).some((name) => name !== 'cursor');

/** The attempts page of a delivery: those numbered below this. */
export function parseAttemptsBefore(params: SearchParams): number | undefined {
  const value = params['attemptsBefore'];
  if (typeof value !== 'string' || !/^[1-9]\d{0,8}$/.test(value)) return undefined;
  return Number(value);
}
