import { hmacSha256, matchesDigest } from './hmac.js';
import { accepted, rejected, type SignatureResult } from './result.js';

export const STRIPE_TOLERANCE_SECONDS = 300;

export interface StripeVerification {
  /** The request body exactly as received. */
  rawBody: Buffer;
  /** The `Stripe-Signature` header. */
  header: string | undefined;
  /** The endpoint secret, the whole `whsec_...` string. */
  secret: string;
  toleranceSeconds?: number;
  now?: Date;
}

export function verifyStripeSignature({
  rawBody,
  header,
  secret,
  toleranceSeconds = STRIPE_TOLERANCE_SECONDS,
  now = new Date(),
}: StripeVerification): SignatureResult {
  if (!header) return rejected('missing_header');

  const parsed = parseHeader(header);
  if (!parsed) return rejected('malformed_header');

  // The signed text uses the timestamp exactly as it appears in the header.
  const expected = hmacSha256(secret, `${parsed.timestamp}.`, rawBody);
  // During a secret rotation Stripe sends one v1 value per active secret.
  if (!parsed.signatures.some((signature) => matchesDigest(signature, expected))) {
    return rejected('signature_mismatch');
  }

  // Both directions: a timestamp far in the future would stay replayable for longer.
  const ageSeconds = Math.floor(now.getTime() / 1000) - Number(parsed.timestamp);
  if (Math.abs(ageSeconds) > toleranceSeconds) {
    return rejected('timestamp_out_of_tolerance');
  }

  return accepted;
}

/** Parses `t=...,v1=...,v1=...`. Other schemes, such as `v0`, are ignored. */
function parseHeader(header: string) {
  const timestamps: string[] = [];
  const signatures: string[] = [];

  for (const item of header.split(',')) {
    const separator = item.indexOf('=');
    const name = item.slice(0, separator).trim();
    const value = item.slice(separator + 1).trim();
    if (separator < 0) return undefined;
    if (name === 't') timestamps.push(value);
    if (name === 'v1') signatures.push(value);
  }

  const [timestamp, ...extra] = timestamps;
  if (!timestamp || extra.length > 0 || !/^\d{1,12}$/.test(timestamp)) return undefined;
  if (signatures.length === 0) return undefined;

  return { timestamp, signatures };
}
