/**
 * Encryption for stored signing secrets (AES-256-GCM). Node only.
 *
 * Ciphertext format: `v1.<iv>.<ciphertext>.<tag>`, each part base64url. A future
 * format, for example one that supports key rotation, gets a new version prefix.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const VERSION = 'v1';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/**
 * Where a ciphertext is stored. It is authenticated but not stored, so a ciphertext
 * copied to another row or column fails to decrypt. `rowId` must be the ID as the
 * database returns it, not as a client typed it.
 */
export interface SecretLocation {
  table: 'sources' | 'destinations';
  column: 'signing_secret_encrypted';
  rowId: string;
}

export class SecretDecryptionError extends Error {
  override name = 'SecretDecryptionError';
}

export function parseEncryptionKey(base64: string): Buffer {
  const key = Buffer.from(base64, 'base64');
  // Buffer.from ignores invalid characters, so compare against a re-encoding.
  if (key.length !== KEY_BYTES || key.toString('base64') !== base64) {
    throw new Error(`The encryption key must be ${String(KEY_BYTES)} bytes, encoded as base64`);
  }
  return key;
}

export function encryptSecret(plaintext: string, key: Buffer, location: SecretLocation): string {
  if (plaintext === '') {
    throw new Error('Refusing to encrypt an empty secret');
  }
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(additionalData(location));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);

  return [VERSION, ...[iv, ciphertext, cipher.getAuthTag()].map(toBase64Url)].join('.');
}

export function decryptSecret(stored: string, key: Buffer, location: SecretLocation): string {
  const [version, iv, ciphertext, tag, ...rest] = stored.split('.');
  if (version !== VERSION) {
    throw new SecretDecryptionError('Unsupported secret format version');
  }
  if (!iv || !ciphertext || !tag || rest.length > 0) {
    throw new SecretDecryptionError('Malformed encrypted secret');
  }
  const ivBytes = Buffer.from(iv, 'base64url');
  const tagBytes = Buffer.from(tag, 'base64url');
  // GCM accepts shortened tags unless the length is enforced.
  if (ivBytes.length !== IV_BYTES || tagBytes.length !== TAG_BYTES) {
    throw new SecretDecryptionError('Malformed encrypted secret');
  }

  try {
    const decipher = createDecipheriv(ALGORITHM, key, ivBytes, { authTagLength: TAG_BYTES });
    decipher.setAAD(additionalData(location));
    decipher.setAuthTag(tagBytes);
    return Buffer.concat([
      decipher.update(Buffer.from(ciphertext, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch (cause) {
    throw new SecretDecryptionError('Could not decrypt the secret', { cause });
  }
}

const additionalData = ({ table, column, rowId }: SecretLocation) =>
  Buffer.from(`${table}.${column}:${rowId}`, 'utf8');

const toBase64Url = (bytes: Buffer) => bytes.toString('base64url');
