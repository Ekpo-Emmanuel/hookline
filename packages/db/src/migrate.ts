import { createDatabase } from './client.js';
import { runMigrations } from './run-migrations.js';

const connectionString = process.env['DATABASE_URL'];
if (!connectionString) {
  throw new Error('DATABASE_URL is not set');
}

const { db, pool } = createDatabase(connectionString);
try {
  await runMigrations(db);
  console.log('Migrations applied');
} finally {
  await pool.end();
}
