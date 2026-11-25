import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  decryptSecret,
  encryptSecret,
  parseEncryptionKey,
  SecretDecryptionError,
  type SecretLocation,
} from './secrets.js';

const key = randomBytes(32);
const location: SecretLocation = {
  table: 'sources',
  column: 'signing_secret_encrypted',
  rowId: randomUUID(),
};
const plaintext = 'whsec_test_ünïcode';

/** Flips one bit in one of the dot-separated parts. */
function tamper(stored: string, part: number): string {
  const parts = stored.split('.');
  const bytes = Buffer.from(parts[part] ?? '', 'base64url');
  bytes.writeUInt8(bytes.readUInt8(0) ^ 1, 0);
  parts[part] = bytes.toString('base64url');
  return parts.join('.');
}

describe('secret encryption', () => {
  it('round-trips a secret', () => {
    const stored = encryptSecret(plaintext, key, location);

    expect(decryptSecret(stored, key, location)).toBe(plaintext);
  });

  it('uses the versioned format and does not contain the plaintext', () => {
    const stored = encryptSecret(plaintext, key, location);

    expect(stored).toMatch(/^v1\.[\w-]{16}\.[\w-]+\.[\w-]{22}$/);
    expect(stored).not.toContain('whsec');
  });

  it('uses a new IV every time', () => {
    const first = encryptSecret(plaintext, key, location).split('.');
    const second = encryptSecret(plaintext, key, location).split('.');

    expect(first[1]).not.toBe(second[1]);
    expect(first[2]).not.toBe(second[2]);
  });

  it('refuses an empty secret', () => {
    expect(() => encryptSecret('', key, location)).toThrow('empty');
  });

  it('fails with the wrong key', () => {
    const stored = encryptSecret(plaintext, key, location);

    expect(() => decryptSecret(stored, randomBytes(32), location)).toThrow(SecretDecryptionError);
  });

  it.each([
    ['IV', 1],
    ['ciphertext', 2],
    ['tag', 3],
  ])('fails when the %s is changed', (_name, part) => {
    const stored = tamper(encryptSecret(plaintext, key, location), part);

    expect(() => decryptSecret(stored, key, location)).toThrow(SecretDecryptionError);
  });

  it.each([
    ['row', { rowId: randomUUID() }],
    ['table', { table: 'destinations' as const }],
  ])('fails when the ciphertext is moved to another %s', (_name, change) => {
    const stored = encryptSecret(plaintext, key, location);

    expect(() => decryptSecret(stored, key, { ...location, ...change })).toThrow(
      SecretDecryptionError,
    );
  });

  it('rejects a shortened tag', () => {
    const parts = encryptSecret(plaintext, key, location).split('.');
    parts[3] = Buffer.from(parts[3] ?? '', 'base64url')
      .subarray(0, 4)
      .toString('base64url');

    expect(() => decryptSecret(parts.join('.'), key, location)).toThrow('Malformed');
  });

  it.each(['', 'plaintext', 'v2.a.b.c'])('rejects the unsupported value %j', (stored) => {
    expect(() => decryptSecret(stored, key, location)).toThrow('version');
  });

  it.each(['v1.a.b', 'v1.a.b.c.d'])('rejects the malformed value %j', (stored) => {
    expect(() => decryptSecret(stored, key, location)).toThrow('Malformed');
  });
});

describe('parseEncryptionKey', () => {
  it('accepts 32 bytes of base64', () => {
    expect(parseEncryptionKey(key.toString('base64'))).toEqual(key);
  });

  it.each([
    ['empty', ''],
    ['too short', randomBytes(16).toString('base64')],
    ['too long', randomBytes(33).toString('base64')],
    ['padded with junk', `${key.toString('base64')}!!`],
  ])('rejects a key that is %s', (_name, value) => {
    expect(() => parseEncryptionKey(value)).toThrow('32 bytes');
  });
});
