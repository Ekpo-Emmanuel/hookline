import type { DeliverySummary } from '@hookline/shared/api';

/** A newest page is refreshed while something on it can still change by itself. */
export const showsPending = (rows: readonly Pick<DeliverySummary, 'status'>[]) =>
  rows.some((row) => row.status === 'pending');
