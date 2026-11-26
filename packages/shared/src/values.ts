/**
 * Lists of values with no imports, so that code in the browser can use them without
 * loading zod. They repeat database enums, because this package must not depend on
 * database code. The API's contract test compares them.
 */
export const PROVIDERS = ['stripe', 'github'] as const;
export const DELIVERY_STATUSES = ['pending', 'delivered', 'dead'] as const;
export const DEAD_REASONS = ['attempts_exhausted', 'expired'] as const;
export const CIRCUIT_STATES = ['closed', 'open', 'half_open'] as const;
export const ATTEMPT_OUTCOMES = [
  'success',
  'http_error',
  'timeout',
  'connection_error',
  'tls_error',
  'blocked_address',
  'internal_error',
  'aborted',
  'abandoned',
] as const;
