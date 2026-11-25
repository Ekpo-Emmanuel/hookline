import { createHmac, timingSafeEqual } from 'node:crypto';

const SHA256_HEX = /^[0-9a-f]{64}$/i;

export function hmacSha256(secret: string, ...parts: (string | Buffer)[]): Buffer {
  // HMAC accepts an empty key, and anyone can sign with it.
  if (secret === '') {
    throw new Error('The signing secret is empty');
  }
  const hmac = createHmac('sha256', secret);
  for (const part of parts) hmac.update(part);
  return hmac.digest();
}

/** Constant-time comparison of a hex signature with the expected digest. */
export function matchesDigest(candidateHex: string, expected: Buffer): boolean {
  // The format check reveals only whether the input is a well-formed SHA-256 digest.
  // It also guarantees equal lengths, which timingSafeEqual requires.
  return (
    SHA256_HEX.test(candidateHex) && timingSafeEqual(Buffer.from(candidateHex, 'hex'), expected)
  );
}
