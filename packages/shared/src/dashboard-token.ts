/**
 * How the dashboard's server tells the API which user it acts for: a short-lived token
 * signed with Ed25519. The dashboard holds the private key and the API only the public
 * key. The token says who is asking. It grants nothing by itself: the API looks up the
 * user's membership on every request.
 *
 * Node only.
 */
import { createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto';
import { errors, jwtVerify, SignJWT } from 'jose';

export const TOKEN_SECONDS = 60;
/** How far the two servers' clocks may differ. */
const CLOCK_TOLERANCE_SECONDS = 5;

const ISSUER = 'hookline-dashboard';
const ALGORITHM = 'EdDSA';

/**
 * One audience per purpose, so that neither kind of token is accepted for the other:
 * `management` acts in one workspace, `onboarding` only asks which one is the user's.
 */
export const AUDIENCES = {
  management: 'hookline-api',
  onboarding: 'hookline-api:onboarding',
} as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function ed25519(key: KeyObject): KeyObject {
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Not an Ed25519 key');
  return key;
}

/** From base64 of the PKCS #8 form. Errors never include the key. */
export function parsePrivateKey(base64: string): KeyObject {
  try {
    return ed25519(
      createPrivateKey({ key: Buffer.from(base64, 'base64'), format: 'der', type: 'pkcs8' }),
    );
  } catch {
    throw new Error('Not an Ed25519 private key in base64 PKCS #8 form');
  }
}

/** From base64 of the SPKI form. */
export function parsePublicKey(base64: string): KeyObject {
  try {
    return ed25519(
      createPublicKey({ key: Buffer.from(base64, 'base64'), format: 'der', type: 'spki' }),
    );
  } catch {
    throw new Error('Not an Ed25519 public key in base64 SPKI form');
  }
}

export type TokenClaims =
  | { purpose: 'management'; userId: string; workspaceId: string }
  | { purpose: 'onboarding'; userId: string };

export function signDashboardToken(
  privateKey: KeyObject,
  claims: TokenClaims,
  now = Date.now(),
): Promise<string> {
  const issuedAt = Math.floor(now / 1000);
  return new SignJWT(claims.purpose === 'management' ? { ws: claims.workspaceId } : {})
    .setProtectedHeader({ alg: ALGORITHM })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCES[claims.purpose])
    .setSubject(claims.userId)
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + TOKEN_SECONDS)
    .sign(privateKey);
}

/** Returns undefined for anything but a current token of this purpose. */
export async function verifyDashboardToken<P extends TokenClaims['purpose']>(
  publicKey: KeyObject,
  purpose: P,
  token: string,
  now = Date.now(),
): Promise<Extract<TokenClaims, { purpose: P }> | undefined> {
  try {
    const { payload } = await jwtVerify(token, publicKey, {
      // Only this algorithm, whatever the token's header says.
      algorithms: [ALGORITHM],
      issuer: ISSUER,
      audience: AUDIENCES[purpose],
      requiredClaims: ['sub', 'iat', 'exp'],
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
      maxTokenAge: TOKEN_SECONDS,
      currentDate: new Date(now),
    });
    const { sub, iat, exp, ws } = payload;
    // A signer cannot ask for a longer life than the one allowed.
    if (iat === undefined || exp === undefined || exp - iat > TOKEN_SECONDS) return undefined;
    if (sub === undefined || !UUID.test(sub)) return undefined;
    if (purpose === 'onboarding') {
      return { purpose, userId: sub } as Extract<TokenClaims, { purpose: P }>;
    }
    if (typeof ws !== 'string' || !UUID.test(ws)) return undefined;
    return { purpose, userId: sub, workspaceId: ws } as Extract<TokenClaims, { purpose: P }>;
  } catch (error) {
    if (error instanceof errors.JOSEError) return undefined;
    throw error;
  }
}
