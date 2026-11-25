import { describe, expect, it } from 'vitest';
import {
  backoffDelayMs,
  isSuccessStatus,
  MAX_ATTEMPTS,
  nominalDelayMs,
  parseRetryAfterMs,
  retryDelayMs,
} from './retry-policy.js';

const lowest = () => 0;
const highest = () => 1 - Number.EPSILON;
const hours = (value: number) => value * 3_600_000;
const SIX_HOURS = hours(6);

// Written out in seconds, so that a change to the schedule has to change this table.
const SCHEDULE_SECONDS = [10, 40, 160, 640, 2560, 10240, 21600, 21600, 21600, 21600, 21600];

describe('backoff schedule', () => {
  it('allows 12 attempts, so 11 retries', () => {
    expect(MAX_ATTEMPTS).toBe(12);
    expect(SCHEDULE_SECONDS).toHaveLength(MAX_ATTEMPTS - 1);
  });

  it.each(SCHEDULE_SECONDS.map((seconds, index) => [index + 1, seconds]))(
    'after failure %i is between half and all of %i seconds',
    (failures, seconds) => {
      expect(nominalDelayMs(failures)).toBe(seconds * 1000);
      expect(backoffDelayMs(failures, lowest)).toBe(seconds * 500);
      expect(backoffDelayMs(failures, highest)).toBe(seconds * 1000);
      expect(backoffDelayMs(failures, () => 0.5)).toBe(seconds * 750);
    },
  );

  it('spans 16.9 to 33.8 hours, 25.3 on average', () => {
    const total = (random: () => number) =>
      SCHEDULE_SECONDS.reduce(
        (sum, _seconds, index) => sum + backoffDelayMs(index + 1, random),
        0,
      ) / hours(1);

    expect(total(lowest)).toBeCloseTo(16.9, 1);
    expect(total(() => 0.5)).toBeCloseTo(25.3, 1);
    expect(total(highest)).toBeCloseTo(33.8, 1);
  });
});

describe('Retry-After', () => {
  const now = new Date('2026-01-01T00:00:00Z');

  it.each([
    ['0', 0],
    ['120', 120_000],
    [' 5 ', 5000],
    ['999999999999', SIX_HOURS],
    ['Thu, 01 Jan 2026 00:02:00 GMT', 120_000],
    ['Wed, 31 Dec 2025 23:00:00 GMT', 0],
    ['Fri, 02 Jan 2026 00:00:00 GMT', SIX_HOURS],
  ])('reads %j', (value, expected) => {
    expect(parseRetryAfterMs(value, now)).toBe(expected);
  });

  it.each([undefined, '', '-5', '1.5', '1e3', 'soon', '2026-01-01T00:02:00Z', 'Thu, 99'])(
    'ignores %j',
    (value) => {
      expect(parseRetryAfterMs(value, now)).toBeUndefined();
    },
  );

  const delay = (status: number, retryAfter: string | undefined, failures = 1) =>
    retryDelayMs(failures, { status, retryAfter }, { random: highest, now });

  it.each([429, 503])('lengthens the delay on %i', (status) => {
    expect(delay(status, '3600')).toBe(3_600_000);
  });

  it('never shortens the backoff', () => {
    expect(delay(429, '1', 4)).toBe(640_000);
  });

  it.each([400, 500, 502])('is ignored on %i', (status) => {
    expect(delay(status, '3600')).toBe(10_000);
  });

  it('falls back to backoff without a response', () => {
    expect(retryDelayMs(2, undefined, { random: highest })).toBe(40_000);
  });
});

describe('isSuccessStatus', () => {
  it.each([200, 201, 204, 299])('accepts %i', (status) => {
    expect(isSuccessStatus(status)).toBe(true);
  });

  it.each([101, 199, 300, 301, 302, 304, 307, 400, 408, 410, 429, 500, 503])(
    'rejects %i',
    (status) => {
      expect(isSuccessStatus(status)).toBe(false);
    },
  );
});
