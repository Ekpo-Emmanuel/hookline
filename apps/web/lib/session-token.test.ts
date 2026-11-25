import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  createSessionToken,
  isCorrectPassword,
  isValidSessionToken,
  SESSION_SECONDS,
} from './session-token';

const SECRET = 'test-session-secret-0123456789abcdef';
const NOW = Date.UTC(2026, 0, 1);
const later = (seconds: number) => NOW + seconds * 1000;

/** A correctly signed token with any expiry. */
const signed = (expiresAt: number | string, secret = SECRET) =>
  `v1.${String(expiresAt)}.${createHmac('sha256', secret)
    .update(`hookline-session.v1.${String(expiresAt)}`)
    .digest('base64url')}`;

describe('a session token', () => {
  const token = createSessionToken(SECRET, NOW);
  const nowSeconds = NOW / 1000;

  it('is valid for 12 hours and not a second longer', () => {
    expect(SESSION_SECONDS).toBe(43_200);
    expect(isValidSessionToken(token, SECRET, NOW)).toBe(true);
    expect(isValidSessionToken(token, SECRET, later(SESSION_SECONDS - 1))).toBe(true);
    expect(isValidSessionToken(token, SECRET, later(SESSION_SECONDS))).toBe(false);
  });

  it('is refused under another secret', () => {
    expect(isValidSessionToken(token, `${SECRET}x`, NOW)).toBe(false);
  });

  it('cannot have its expiry changed', () => {
    const [version, expiresAt, signature] = token.split('.') as [string, string, string];
    const extended = [version, String(Number(expiresAt) - 1), signature].join('.');

    expect(isValidSessionToken(extended, SECRET, NOW)).toBe(false);
  });

  it('is refused when it claims to last longer than a session, even if signed', () => {
    expect(isValidSessionToken(signed(nowSeconds + SESSION_SECONDS), SECRET, NOW)).toBe(true);
    expect(isValidSessionToken(signed(nowSeconds + SESSION_SECONDS + 1), SECRET, NOW)).toBe(false);
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['not a token', 'admin'],
    ['without a signature', `v1.${String(nowSeconds + 60)}.`],
    ['of another version', signed(nowSeconds + 60).replace('v1.', 'v2.')],
    ['with an odd expiry', signed(`0${String(nowSeconds + 60)}`)],
    ['with something appended', `${token}.x`],
    ['with a trailing newline', `${token}\n`],
  ])('is refused when %s', (_name, candidate) => {
    expect(isValidSessionToken(candidate, SECRET, NOW)).toBe(false);
  });
});

describe('the password check', () => {
  it('accepts only the exact password', () => {
    expect(isCorrectPassword('a-long-test-password', 'a-long-test-password')).toBe(true);
    for (const wrong of [
      '',
      'a-long-test-passwor',
      'a-long-test-password ',
      'A-long-test-password',
    ]) {
      expect(isCorrectPassword(wrong, 'a-long-test-password')).toBe(false);
    }
  });
});
