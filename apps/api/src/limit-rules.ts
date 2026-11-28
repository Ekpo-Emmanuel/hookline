/**
 * The API's rate limits. The numbers are starting points, not measured. Ingest limits
 * are generous on purpose: a provider may not send a refused webhook again.
 */
import type { Rule } from '@hookline/limits';

const perMinute = (count: number): Rule => ({ capacity: count, perSecond: count / 60 });

export interface ApiLimits {
  /** Ingest requests with a token that no source has, per client address. */
  unknownIngestToken: Rule;
  /** Ingest requests of one workspace. */
  ingest: Rule;
  /** API keys that were refused, per client address. */
  failedApiKey: Rule;
  /** Requests made with the API keys of one workspace. */
  apiKeyRequests: Rule;
  /**
   * Requests of one workspace's signed-in users. Counted apart from its keys, so that
   * a key that floods the API cannot keep its owner from revoking it.
   */
  userRequests: Rule;
}

export const DEFAULT_LIMITS: ApiLimits = {
  unknownIngestToken: perMinute(30),
  ingest: { capacity: 200, perSecond: 50 },
  failedApiKey: perMinute(30),
  apiKeyRequests: perMinute(600),
  userRequests: perMinute(600),
};
