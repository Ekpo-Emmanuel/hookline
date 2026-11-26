/** `pnpm db:auth-login`: makes the login named in AUTH_DATABASE_URL. */
import { createAuthLogin } from './auth-login.js';

const adminUrl = process.env['DATABASE_URL'];
const authUrl = URL.parse(process.env['AUTH_DATABASE_URL'] ?? '');
if (!adminUrl || !authUrl) {
  throw new Error('DATABASE_URL and AUTH_DATABASE_URL must be set. See .env.example.');
}

const name = decodeURIComponent(authUrl.username);
await createAuthLogin(adminUrl, { name, password: decodeURIComponent(authUrl.password) });
// Never the URL: it holds the password.
console.log(`The login ${name} can now reach the auth schema, and nothing else.`);
