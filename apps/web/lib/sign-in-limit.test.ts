import { createRateLimiter } from '@hookline/limits';
import { describe, expect, it } from 'vitest';
import { checkSignInLimit, clientAddress, type SignInStep } from './sign-in-limit';

/** In memory: what Redis does is tested with the limiter. */
const limiter = () => createRateLimiter({ redisUrl: undefined, prefix: 'test' });

async function allowed(
  of: ReturnType<typeof limiter>,
  times: number,
  forwardedFor: (i: number) => string | null,
  hops = 0,
  step: SignInStep = 'sign-in',
) {
  let count = 0;
  for (let i = 0; i < times; i++) {
    if ((await checkSignInLimit(of, step, forwardedFor(i), hops)).allowed) count++;
  }
  return count;
}

describe('the sign-in limit', () => {
  it('without a trusted proxy is one count for all, whatever the header says', async () => {
    const one = limiter();

    expect(await allowed(one, 100, (i) => `203.0.113.${String(i)}`)).toBe(60);
    // The return from GitHub is counted apart.
    expect(await allowed(one, 1, () => null, 0, 'callback')).toBe(1);
  });

  it('behind a trusted proxy counts each address apart', async () => {
    const one = limiter();

    expect(await allowed(one, 30, () => '203.0.113.1', 1)).toBe(10);
    expect(await allowed(one, 30, () => '203.0.113.2', 1)).toBe(10);
    // What the client wrote before the proxy's entry changes nothing.
    expect(await allowed(one, 30, (i) => `198.51.100.${String(i)}, 203.0.113.1`, 1)).toBe(0);
  });

  it.each([
    ['203.0.113.1', 0, undefined],
    ['a, b, c', 1, 'c'],
    ['a, b, c', 2, 'b'],
    ['a', 2, undefined],
    ['', 1, undefined],
    [null, 1, undefined],
  ])('reads %j with %i proxies as %j', (header, hops, address) => {
    expect(clientAddress(header, hops)).toBe(address);
  });
});
