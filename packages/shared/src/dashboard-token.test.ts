import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { SignJWT, UnsecuredJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import {
  AUDIENCES,
  parsePrivateKey,
  parsePublicKey,
  signDashboardToken,
  TOKEN_SECONDS,
  type TokenClaims,
  verifyDashboardToken,
} from './dashboard-token.js';

const pair = () => generateKeyPairSync('ed25519');
const keys = pair();
const NOW = Date.UTC(2026, 0, 1);
const userId = randomUUID();
const workspaceId = randomUUID();
const management: TokenClaims = { purpose: 'management', userId, workspaceId };

const verify = (token: string, now = NOW) =>
  verifyDashboardToken(keys.publicKey, 'management', token, now);

/** A token signed with the right key but any content. */
function forged(
  change: {
    audience?: string;
    issuer?: string;
    subject?: string;
    ws?: unknown;
    issuedAt?: number | null;
    expiresIn?: number | null;
  } = {},
) {
  const issuedAt = Math.floor(NOW / 1000);
  const token = new SignJWT({ ws: 'ws' in change ? change.ws : workspaceId })
    .setProtectedHeader({ alg: 'EdDSA' })
    .setIssuer(change.issuer ?? 'hookline-dashboard')
    .setAudience(change.audience ?? AUDIENCES.management)
    .setSubject(change.subject ?? userId);
  if (change.issuedAt !== null) token.setIssuedAt(change.issuedAt ?? issuedAt);
  if (change.expiresIn !== null) token.setExpirationTime(issuedAt + (change.expiresIn ?? 60));
  return token.sign(keys.privateKey);
}

describe('a dashboard token', () => {
  it('says who is asking, for which workspace', async () => {
    const token = await signDashboardToken(keys.privateKey, management, NOW);

    expect(await verify(token)).toEqual(management);
    expect(await verify(await forged())).toEqual(management);
  });

  it('lasts 60 seconds, give or take the clocks', async () => {
    expect(TOKEN_SECONDS).toBe(60);
    const token = await signDashboardToken(keys.privateKey, management, NOW);

    expect(await verify(token, NOW + 64_000)).toEqual(management);
    expect(await verify(token, NOW + 66_000)).toBeUndefined();
    expect(await verify(token, NOW - 4_000)).toEqual(management);
    expect(await verify(token, NOW - 30_000)).toBeUndefined();
  });

  it('is refused under another key', async () => {
    const token = await signDashboardToken(pair().privateKey, management, NOW);

    expect(await verify(token)).toBeUndefined();
  });

  it.each([
    ['a longer life than allowed', { expiresIn: 61 }],
    ['no expiry', { expiresIn: null }],
    ['no issue time', { issuedAt: null }],
    ['another audience', { audience: 'another-api' }],
    ['another issuer', { issuer: 'someone' }],
    ['a user that is not an ID', { subject: 'admin' }],
    ['no workspace', { ws: undefined }],
    ['a workspace that is not an ID', { ws: '*' }],
  ])('is refused with %s, even if correctly signed', async (_name, change) => {
    expect(await verify(await forged(change))).toBeUndefined();
  });

  it('cannot use another algorithm', async () => {
    // Signed with the public key as an HMAC secret, the classic confusion.
    const secret = keys.publicKey.export({ format: 'der', type: 'spki' });
    const hmac = await new SignJWT({ ws: workspaceId })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('hookline-dashboard')
      .setAudience(AUDIENCES.management)
      .setSubject(userId)
      .setIssuedAt(NOW / 1000)
      .setExpirationTime(NOW / 1000 + 60)
      .sign(secret);
    const unsigned = new UnsecuredJWT({ ws: workspaceId })
      .setIssuer('hookline-dashboard')
      .setAudience(AUDIENCES.management)
      .setSubject(userId)
      .setIssuedAt(NOW / 1000)
      .setExpirationTime(NOW / 1000 + 60)
      .encode();

    expect(await verify(hmac)).toBeUndefined();
    expect(await verify(unsigned)).toBeUndefined();
    expect(await verify('not-a-token')).toBeUndefined();
  });

  it('is only good for its own purpose', async () => {
    const onboarding = await signDashboardToken(
      keys.privateKey,
      { purpose: 'onboarding', userId },
      NOW,
    );
    const acting = await signDashboardToken(keys.privateKey, management, NOW);

    expect(await verify(onboarding)).toBeUndefined();
    expect(await verifyDashboardToken(keys.publicKey, 'onboarding', acting, NOW)).toBeUndefined();
    expect(await verifyDashboardToken(keys.publicKey, 'onboarding', onboarding, NOW)).toEqual({
      purpose: 'onboarding',
      userId,
    });
  });
});

describe('the keys', () => {
  const privateBase64 = keys.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
  const publicBase64 = keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');

  it('are read from base64', () => {
    expect(parsePrivateKey(privateBase64).type).toBe('private');
    expect(parsePublicKey(publicBase64).type).toBe('public');
  });

  it('must be Ed25519, and a private key is not taken as a public one', () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const rsaPublic = rsa.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');

    expect(() => parsePublicKey(rsaPublic)).toThrow('Not an Ed25519 public key');
    expect(() => parsePublicKey(privateBase64)).toThrow('Not an Ed25519 public key');
    expect(() => parsePrivateKey(publicBase64)).toThrow('Not an Ed25519 private key');
    expect(() => parsePrivateKey('secret-text')).toThrow(/^Not an Ed25519 private key/);
  });
});
