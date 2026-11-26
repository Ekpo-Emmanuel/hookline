/**
 * `pnpm auth:keys`: prints new values for .env. Run it in your own terminal. The
 * values are secrets, except the public key.
 */
import { generateKeyPairSync, randomBytes } from 'node:crypto';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const base64 = (key, type) => key.export({ format: 'der', type }).toString('base64');

console.log(`BETTER_AUTH_SECRET=${randomBytes(32).toString('base64url')}`);
console.log(`DASHBOARD_TOKEN_PRIVATE_KEY=${base64(privateKey, 'pkcs8')}`);
console.log(`DASHBOARD_TOKEN_PUBLIC_KEY=${base64(publicKey, 'spki')}`);
// Letters and digits only, so that it needs no escaping inside the database URL.
console.log(
  `AUTH_DATABASE_URL=postgres://hookline_auth_app:${randomBytes(24).toString('hex')}@127.0.0.1:5432/hookline`,
);
