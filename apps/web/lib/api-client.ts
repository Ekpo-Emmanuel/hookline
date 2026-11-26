/** Reads from the management API. Used on the server only, through lib/api.ts. */
import type { z } from 'zod';
import type { ApiConfig } from './api-config';

export const API_TIMEOUT_MS = 10_000;

export type Problem =
  /** No answer, or none in time. */
  | 'unreachable'
  /** The API refused the admin key. */
  | 'unauthorized'
  | 'not-found'
  /** The API refused the filters or the cursor. */
  | 'bad-request'
  /** Another status, or a response that does not match its schema. */
  | 'unexpected';

export type Result<T> = { ok: true; data: T } | { ok: false; problem: Problem };

const PROBLEMS: Partial<Record<number, Problem>> = {
  400: 'bad-request',
  401: 'unauthorized',
  404: 'not-found',
};

export async function apiGet<T extends z.ZodType>(
  config: ApiConfig,
  path: string,
  schema: T,
  query?: URLSearchParams,
): Promise<Result<z.infer<T>>> {
  const search = query && query.size > 0 ? `?${query.toString()}` : '';
  let status: number;
  let body: unknown;
  try {
    const response = await fetch(`${config.baseUrl}${path}${search}`, {
      headers: { authorization: `Bearer ${config.adminKey}`, accept: 'application/json' },
      cache: 'no-store',
      // The API never redirects. Following one could send the request somewhere else.
      redirect: 'error',
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
    status = response.status;
    body = status === 200 ? await response.json() : undefined;
  } catch (error) {
    return failed(path, error instanceof SyntaxError ? 'unexpected' : 'unreachable');
  }

  if (status !== 200) return failed(path, PROBLEMS[status] ?? 'unexpected');
  const parsed = schema.safeParse(body);
  return parsed.success ? { ok: true, data: parsed.data } : failed(path, 'unexpected');
}

function failed(path: string, problem: Problem): { ok: false; problem: Problem } {
  // The path holds IDs at most. The key, the query and the response are not logged.
  if (problem !== 'not-found') console.error(`API read failed: ${path}: ${problem}`);
  return { ok: false, problem };
}
