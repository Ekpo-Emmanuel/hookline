/**
 * `pnpm db:seed-dev-user`: creates the user of the local development sign-in. It
 * refuses unless LOCAL_ONLY_DEV_LOGIN is on and PUBLIC_BASE_URL is local.
 */
import { localOnlyWarning, parseDevLogin } from '@hookline/shared/local-only';
import { createDatabase } from './client.js';
import { seedLocalDevUser } from './local-dev-user.js';

const url = process.env['DATABASE_URL'];
if (!url) throw new Error('DATABASE_URL must be set. See .env.example.');
const enabled = parseDevLogin({
  value: process.env['LOCAL_ONLY_DEV_LOGIN'],
  publicVariable: 'PUBLIC_BASE_URL',
  publicUrl: process.env['PUBLIC_BASE_URL'] ?? '',
});
if (!enabled) {
  throw new Error('LOCAL_ONLY_DEV_LOGIN is not on, so no local development user is made.');
}

console.warn(
  localOnlyWarning('LOCAL_ONLY_DEV_LOGIN', ['Creating a user that signs in without a password.']),
);
const { db, pool } = createDatabase(url, { max: 1 });
try {
  await seedLocalDevUser(db);
  console.log('The local development user and its workspace are there.');
} finally {
  await pool.end();
}
