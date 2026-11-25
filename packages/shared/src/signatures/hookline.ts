/**
 * The signature on requests that Hookline sends to a destination. The signed content is
 * `<timestamp>.<deliveryId>.<raw body>`. The delivery ID is signed because receivers
 * dedupe on it: otherwise a replayed request with a changed ID would look new.
 */
import { hmacSha256, matchesDigest } from './hmac.js';
import { accepted, rejected, type SignatureResult } from './result.js';

export const HOOKLINE_TOLERANCE_SECONDS = 300;

export const HOOKLINE_HEADERS = {
  deliveryId: 'x-hookline-delivery-id',
  timestamp: 'x-hookline-timestamp',
  signature: 'x-hookline-signature',
  /** Informational. Not signed. */
  eventType: 'x-hookline-event-type',
} as const;

const SCHEME = 'v1=';

interface SignedContent {
  rawBody: Buffer;
  deliveryId: string;
  /** Unix seconds, exactly as sent in the header. */
  timestamp: string;
  /** The destination's whole `hlsec_...` secret. */
  secret: string;
}

const digest = ({ rawBody, deliveryId, timestamp, secret }: SignedContent) =>
  hmacSha256(secret, `${timestamp}.${deliveryId}.`, rawBody);

export function signHooklineRequest(content: SignedContent): string {
  return `${SCHEME}${digest(content).toString('hex')}`;
}

export interface HooklineVerification {
  rawBody: Buffer;
  secret: string;
  deliveryId: string | undefined;
  timestamp: string | undefined;
  signature: string | undefined;
  toleranceSeconds?: number;
  now?: Date;
}

/** For receivers. Dedupe on the delivery ID only after this returns valid. */
export function verifyHooklineSignature({
  rawBody,
  secret,
  deliveryId,
  timestamp,
  signature,
  toleranceSeconds = HOOKLINE_TOLERANCE_SECONDS,
  now = new Date(),
}: HooklineVerification): SignatureResult {
  if (!deliveryId || !timestamp || !signature) return rejected('missing_header');
  // A dot in the ID would make the boundary with the body ambiguous.
  if (!/^\d{1,12}$/.test(timestamp) || deliveryId.includes('.')) {
    return rejected('malformed_header');
  }

  // Several comma-separated values leave room for secret rotation.
  const candidates = signature
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value.startsWith(SCHEME));
  if (candidates.length === 0) return rejected('malformed_header');

  const expected = digest({ rawBody, secret, deliveryId, timestamp });
  if (!candidates.some((value) => matchesDigest(value.slice(SCHEME.length), expected))) {
    return rejected('signature_mismatch');
  }

  const ageSeconds = Math.floor(now.getTime() / 1000) - Number(timestamp);
  if (Math.abs(ageSeconds) > toleranceSeconds) return rejected('timestamp_out_of_tolerance');

  return accepted;
}
