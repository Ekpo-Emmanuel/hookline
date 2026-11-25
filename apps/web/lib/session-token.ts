/**
 * The dashboard's session: `v1.<expiry in seconds>.<HMAC-SHA256>`. It carries no data
 * besides its expiry, because there is one shared user. The server keeps no list of
 * sessions, so one session cannot be revoked. Changing the secret ends all of them.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const SESSION_SECONDS = 12 * 60 * 60;

const FORMAT = /^v1\.([1-9]\d{0,11})\.([A-Za-z0-9_-]{43})$/;

const sign = (expiresAt: string, secret: string) =>
  createHmac('sha256', secret).update(`hookline-session.v1.${expiresAt}`).digest('base64url');

const digest = (value: string) => createHash('sha256').update(value).digest();
// Hashing gives equal lengths, so the comparison does not reveal a length.
const isEqual = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));

const toSeconds = (milliseconds: number) => Math.floor(milliseconds / 1000);

export function createSessionToken(secret: string, now = Date.now()): string {
  const expiresAt = String(toSeconds(now) + SESSION_SECONDS);
  return `v1.${expiresAt}.${sign(expiresAt, secret)}`;
}

export function isValidSessionToken(
  token: string | undefined,
  secret: string,
  now = Date.now(),
): boolean {
  const [, expiresAt, signature] = FORMAT.exec(token ?? '') ?? [];
  if (expiresAt === undefined || signature === undefined) return false;
  if (!isEqual(signature, sign(expiresAt, secret))) return false;
  const remaining = Number(expiresAt) - toSeconds(now);
  // Nothing issued here lasts longer than one session.
  return remaining > 0 && remaining <= SESSION_SECONDS;
}

export const isCorrectPassword = (candidate: string, password: string) =>
  isEqual(candidate, password);
