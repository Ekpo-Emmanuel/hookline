import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { signHooklineRequest, verifyHooklineSignature } from './hookline.js';

const secret = 'hlsec_test';
const deliveryId = '01a210b6-2522-7224-bf7c-8fe0a151fbd5';
const rawBody = Buffer.from([0x7b, 0x00, 0xff, 0x7d]);
const now = new Date('2026-01-01T00:00:00Z');
const timestamp = String(now.getTime() / 1000);

// Built by hand from the documented scheme, not with the code under test.
const documented = `v1=${createHmac('sha256', secret)
  .update(`${timestamp}.${deliveryId}.`)
  .update(rawBody)
  .digest('hex')}`;

type Overrides = Partial<Parameters<typeof verifyHooklineSignature>[0]>;
const verify = (overrides: Overrides = {}) =>
  verifyHooklineSignature({
    rawBody,
    secret,
    deliveryId,
    timestamp,
    signature: documented,
    now,
    ...overrides,
  });

const failure = (reason: string) => ({ valid: false, reason });

describe('Hookline signature', () => {
  it('signs timestamp, delivery ID and raw body', () => {
    expect(signHooklineRequest({ rawBody, secret, deliveryId, timestamp })).toBe(documented);
  });

  it('verifies', () => {
    expect(verify()).toEqual({ valid: true });
  });

  it.each<[string, Overrides]>([
    ['body', { rawBody: Buffer.from('{}') }],
    ['delivery ID', { deliveryId: '01a210b6-0000-7000-8000-000000000000' }],
    ['timestamp', { timestamp: String(Number(timestamp) + 1) }],
    ['secret', { secret: 'hlsec_other' }],
  ])('rejects a changed %s', (_name, change) => {
    expect(verify(change)).toEqual(failure('signature_mismatch'));
  });

  it.each(['deliveryId', 'timestamp', 'signature'])('requires %s', (name) => {
    expect(verify({ [name]: undefined })).toEqual(failure('missing_header'));
  });

  it.each<Overrides>([
    { timestamp: 'now' },
    { deliveryId: 'a.b' },
    { signature: documented.slice(3) },
  ])('rejects the malformed header %j', (change) => {
    expect(verify(change)).toEqual(failure('malformed_header'));
  });

  it('accepts any matching value in a list', () => {
    expect(verify({ signature: `v1=${'0'.repeat(64)}, ${documented}` })).toEqual({ valid: true });
  });

  it.each([-301, 301])('rejects a request %i seconds from now', (offset) => {
    const at = new Date(now.getTime() + offset * 1000);

    expect(verify({ now: at })).toEqual(failure('timestamp_out_of_tolerance'));
  });
});
