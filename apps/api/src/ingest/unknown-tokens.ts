/**
 * Remembers, for a short time, hashes of ingest tokens that no source has, so that a
 * caller who repeats one does not cause a lookup each time. It helps with repeats only:
 * every new token still costs a lookup.
 *
 * An unknown token cannot become a known one, because the server makes tokens at
 * random (short of restoring a database). Only hashes are held, in this process.
 */
export const UNKNOWN_TOKEN_TTL_MS = 60_000;
export const MAX_UNKNOWN_TOKENS = 10_000;

export function createUnknownTokens(now: () => number = Date.now) {
  // The map's order is the order of last use.
  const expiries = new Map<string, number>();
  return {
    has(hash: string): boolean {
      const expiry = expiries.get(hash);
      if (expiry === undefined) return false;
      expiries.delete(hash);
      if (expiry <= now()) return false;
      // Moved to the end, with the same expiry: use does not extend it.
      expiries.set(hash, expiry);
      return true;
    },
    add(hash: string): void {
      expiries.delete(hash);
      expiries.set(hash, now() + UNKNOWN_TOKEN_TTL_MS);
      const [oldest] = expiries.keys();
      if (expiries.size > MAX_UNKNOWN_TOKENS && oldest !== undefined) expiries.delete(oldest);
    },
    get size() {
      return expiries.size;
    },
  };
}
