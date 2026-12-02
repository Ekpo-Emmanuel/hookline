/**
 * `pnpm db:seed-demo`: fills the local demo workspace. Needs the user and workspace of
 * the local sign-in (`pnpm db:seed-dev-user`), a running API, and a sink for the
 * destinations (the Compose stack has all of them).
 *
 * SEED_API_URL (default http://127.0.0.1:3000) is where the API listens, as seen from
 * here. SEED_SINK_URL (default http://sink:4000) is where the worker finds the sink.
 */
import { localOnlyWarning, parseDevLogin } from '@hookline/shared/local-only';
import { createDatabase } from './client.js';
import { seedDemo } from './seed-demo.js';

const url = process.env['DATABASE_URL'];
if (!url) throw new Error('DATABASE_URL must be set. See .env.example.');
const enabled = parseDevLogin({
  value: process.env['LOCAL_ONLY_DEV_LOGIN'],
  publicVariable: 'PUBLIC_BASE_URL',
  publicUrl: process.env['PUBLIC_BASE_URL'] ?? '',
});
if (!enabled) {
  throw new Error('LOCAL_ONLY_DEV_LOGIN is not on, so the demo workspace is not filled.');
}

console.warn(localOnlyWarning('LOCAL_ONLY_DEV_LOGIN', ['Filling the local demo workspace.']));
const setting = (name: string, fallback: string) => {
  const value = process.env[name];
  return value === undefined || value === '' ? fallback : value;
};
const { db, pool } = createDatabase(url, { max: 1 });
try {
  await seedDemo({
    db,
    apiUrl: setting('SEED_API_URL', 'http://127.0.0.1:3000'),
    sinkUrl: setting('SEED_SINK_URL', 'http://sink:4000'),
    log: (line) => {
      console.log(line);
    },
  });
} finally {
  await pool.end();
}
