import { createHash, randomBytes } from 'node:crypto';

export const newIngestToken = () => randomBytes(32).toString('base64url');

// A fast hash without salt is enough: the token has 256 bits of randomness.
export const hashIngestToken = (token: string) => createHash('sha256').update(token).digest('hex');
