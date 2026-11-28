/**
 * Limits on starting a sign-in and on GitHub's return. There is no password to guess:
 * they cap what a stranger can make the dashboard do, such as writing a row for every
 * sign-in that is started. Better Auth's own limiter does not cover calls made from the
 * server.
 *
 * A client's address is known only behind a trusted proxy. Without one, everyone
 * shares one count, so a stranger who keeps it empty also keeps the owner out.
 */
import { addressKey, type RateLimiter, type Rule } from '@hookline/limits';

export type SignInStep = 'sign-in' | 'callback';

export const SHARED_RULE: Rule = { capacity: 60, perSecond: 1 };
export const ADDRESS_RULE: Rule = { capacity: 10, perSecond: 10 / 60 };

/**
 * The address that the outermost trusted proxy saw: counted from the end of
 * X-Forwarded-For, because a client can write anything before it.
 */
export function clientAddress(forwardedFor: string | null, trustedProxyHops: number) {
  if (trustedProxyHops === 0 || forwardedFor === null) return undefined;
  const entry = forwardedFor.split(',').at(-trustedProxyHops)?.trim();
  return entry === '' ? undefined : entry;
}

export function checkSignInLimit(
  limiter: RateLimiter,
  step: SignInStep,
  forwardedFor: string | null,
  trustedProxyHops: number,
) {
  const address = clientAddress(forwardedFor, trustedProxyHops);
  return address === undefined
    ? limiter.check(step, 'shared', SHARED_RULE)
    : limiter.check(step, addressKey(address), ADDRESS_RULE);
}
