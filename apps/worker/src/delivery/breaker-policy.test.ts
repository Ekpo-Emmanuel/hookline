import { describe, expect, it } from 'vitest';
import {
  BASE_COOLDOWN_MS,
  DESTINATION_LIMIT,
  evidenceOf,
  EXPIRY_MS,
  FAILURE_GAP_MS,
  FAILURE_THRESHOLD,
  nextCooldownMs,
  probeWaitMs,
} from './breaker-policy.js';

describe('breaker policy', () => {
  it('has the approved numbers', () => {
    expect([FAILURE_THRESHOLD, DESTINATION_LIMIT]).toEqual([5, 5]);
    expect([FAILURE_GAP_MS, BASE_COOLDOWN_MS, EXPIRY_MS]).toEqual([600_000, 30_000, 259_200_000]);
  });

  it.each(['timeout', 'connection_error', 'tls_error', 'blocked_address'] as const)(
    'counts %s',
    (outcome) => {
      expect(evidenceOf(outcome, undefined)).toBe('counted');
    },
  );

  it.each([301, 302, 401, 403, 404, 408, 410, 429, 500, 502, 503])('counts status %i', (status) => {
    expect(evidenceOf('http_error', status)).toBe('counted');
  });

  it.each([400, 413, 415, 422])('treats status %i as neutral', (status) => {
    expect(evidenceOf('http_error', status)).toBe('neutral');
  });

  it.each(['internal_error', 'aborted', 'abandoned'] as const)(
    'learns nothing from %s',
    (outcome) => {
      expect(evidenceOf(outcome, undefined)).toBe('none');
    },
  );

  it('doubles the cooldown from 30 seconds up to 10 minutes', () => {
    const cooldowns: number[] = [];
    let previous: number | null = null;
    for (let i = 0; i < 7; i++) {
      previous = nextCooldownMs(previous);
      cooldowns.push(previous / 1000);
    }

    expect(cooldowns).toEqual([30, 60, 120, 240, 480, 600, 600]);
  });

  it('lets Retry-After only lengthen the wait', () => {
    expect(probeWaitMs(30_000, undefined)).toBe(30_000);
    expect(probeWaitMs(30_000, 1000)).toBe(30_000);
    expect(probeWaitMs(30_000, 3_600_000)).toBe(3_600_000);
  });
});
