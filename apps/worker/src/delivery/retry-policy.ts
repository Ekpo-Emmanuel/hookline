/** When a failed delivery is tried again, and what counts as failure. Pure functions. */

export const MAX_ATTEMPTS = 12;

const BASE_DELAY_MS = 10_000;
const MULTIPLIER = 4;
export const MAX_DELAY_MS = 6 * 60 * 60 * 1000;

/** The delay before jitter, after `failedAttempts` attempts (1 or more). */
export function nominalDelayMs(failedAttempts: number): number {
  return Math.min(MAX_DELAY_MS, BASE_DELAY_MS * MULTIPLIER ** (failedAttempts - 1));
}

/**
 * Equal jitter: half the nominal delay is guaranteed and the other half is random.
 * `random` returns a number from 0 up to 1.
 */
export function backoffDelayMs(failedAttempts: number, random: () => number = Math.random): number {
  const half = nominalDelayMs(failedAttempts) / 2;
  return Math.round(half + random() * half);
}

/** Statuses whose Retry-After header is honored. */
export const RETRY_AFTER_STATUSES: ReadonlySet<number> = new Set([429, 503]);

/**
 * Milliseconds asked for by a Retry-After header: seconds or an HTTP date. Undefined
 * if the header is missing or invalid. Capped at the longest backoff delay.
 */
export function parseRetryAfterMs(value: string | undefined, now: Date): number | undefined {
  if (value === undefined) return undefined;
  const text = value.trim();
  let milliseconds: number;
  if (/^\d+$/.test(text)) {
    milliseconds = Number(text) * 1000;
  } else if (/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(text)) {
    milliseconds = Date.parse(text) - now.getTime();
  } else {
    return undefined;
  }
  if (Number.isNaN(milliseconds)) return undefined;
  return Math.min(MAX_DELAY_MS, Math.max(0, milliseconds));
}

/**
 * The delay before the next attempt. Retry-After can only lengthen the backoff, never
 * shorten it.
 */
export function retryDelayMs(
  failedAttempts: number,
  response: { status: number; retryAfter: string | undefined } | undefined,
  { random = Math.random, now = new Date() }: { random?: () => number; now?: Date } = {},
): number {
  const backoff = backoffDelayMs(failedAttempts, random);
  if (!response || !RETRY_AFTER_STATUSES.has(response.status)) return backoff;
  return Math.max(backoff, parseRetryAfterMs(response.retryAfter, now) ?? 0);
}

/** Only 2xx is success. Redirects are not followed, so 3xx is a failure too. */
export const isSuccessStatus = (status: number) => status >= 200 && status < 300;
