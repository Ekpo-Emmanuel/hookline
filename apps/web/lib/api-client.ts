/** Calls to the management API. Used on the server only. */
import { z } from 'zod';

export const API_TIMEOUT_MS = 10_000;

export interface ApiConfig {
  /** The API's origin, without a trailing slash. */
  baseUrl: string;
  /** A short-lived token for one user. */
  token: string;
}

export type Problem =
  /** No answer, or none in time. */
  | 'unreachable'
  /** The API refused the dashboard's token. */
  | 'unauthorized'
  | 'not-found'
  /** The workspace made too many requests. */
  | 'rate-limited'
  /** The API refused the filters or the cursor. */
  | 'bad-request'
  /** Another status, or a response that does not match its schema. */
  | 'unexpected';

export type Result<T> = { ok: true; data: T } | { ok: false; problem: Problem };

const PROBLEMS: Partial<Record<number, Problem>> = {
  400: 'bad-request',
  401: 'unauthorized',
  404: 'not-found',
  429: 'rate-limited',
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
      headers: { authorization: `Bearer ${config.token}`, accept: 'application/json' },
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
  // The path holds IDs at most. The token, the query and the response are not logged.
  if (problem !== 'not-found') console.error(`API read failed: ${path}: ${problem}`);
  return { ok: false, problem };
}

export type WriteProblem =
  /** The API refused the input. Its messages name the field and rule, never the value. */
  | 'invalid'
  | 'conflict'
  | 'not-found'
  | 'unauthorized'
  /** Too many requests. Nothing was changed. */
  | 'rate-limited'
  /** No usable answer, so the change may or may not have been made. */
  | 'unknown-outcome';

export type WriteResult<T> =
  { ok: true; data: T } | { ok: false; problem: WriteProblem; messages: string[] };

const WRITE_PROBLEMS: Partial<Record<number, WriteProblem>> = {
  400: 'invalid',
  401: 'unauthorized',
  404: 'not-found',
  409: 'conflict',
  429: 'rate-limited',
};

const apiError = z.object({ message: z.union([z.string(), z.array(z.string())]) });

/** `schema` is undefined for an answer without a body (204). */
export async function apiSend<T extends z.ZodType>(
  config: ApiConfig,
  method: 'POST' | 'PUT' | 'DELETE',
  path: string,
  schema: T | undefined,
  body?: unknown,
): Promise<WriteResult<z.infer<T>>> {
  const refused = (problem: WriteProblem, messages: string[] = []) => {
    // Never the body of the request or of the answer: either can hold a secret.
    console.error(`API write failed: ${method} ${path}: ${problem}`);
    return { ok: false as const, problem, messages };
  };

  let response: Response;
  let answer: unknown;
  try {
    response = await fetch(`${config.baseUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${config.token}`,
        accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
    answer = response.status === 204 ? undefined : await response.json();
  } catch {
    return refused('unknown-outcome');
  }

  if (!response.ok) {
    const parsed = apiError.safeParse(answer);
    const messages = parsed.success ? [parsed.data.message].flat() : [];
    return refused(WRITE_PROBLEMS[response.status] ?? 'unknown-outcome', messages);
  }
  if (schema === undefined) return { ok: true, data: undefined as z.infer<T> };
  const parsed = schema.safeParse(answer);
  return parsed.success ? { ok: true, data: parsed.data } : refused('unknown-outcome');
}
