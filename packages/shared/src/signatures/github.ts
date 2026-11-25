import { hmacSha256, matchesDigest } from './hmac.js';
import { accepted, rejected, type SignatureResult } from './result.js';

const PREFIX = 'sha256=';

export interface GitHubVerification {
  /** The request body exactly as received. */
  rawBody: Buffer;
  /** The `X-Hub-Signature-256` header. The SHA-1 header is not accepted. */
  header: string | undefined;
  secret: string;
}

/**
 * GitHub signs only the body: there is no timestamp, so this cannot detect a replayed
 * request. See the README.
 */
export function verifyGitHubSignature({
  rawBody,
  header,
  secret,
}: GitHubVerification): SignatureResult {
  if (!header) return rejected('missing_header');
  if (!header.startsWith(PREFIX)) return rejected('malformed_header');

  const matches = matchesDigest(header.slice(PREFIX.length), hmacSha256(secret, rawBody));
  return matches ? accepted : rejected('signature_mismatch');
}
