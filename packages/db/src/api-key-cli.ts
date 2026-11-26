/**
 * `pnpm api-key:create --name <name> [--workspace <id>]`: makes an API key for a script,
 * with direct access to the database. It prints the key once.
 */
import { parseArgs } from 'node:util';
import { eq } from 'drizzle-orm';
import { insertApiKey } from './api-keys.js';
import { createDatabase } from './client.js';
import { DEFAULT_WORKSPACE_ID } from './default-workspace.js';
import { workspaces } from './schema/workspaces.js';

const USAGE = 'Usage: pnpm api-key:create --name <name> [--workspace <workspace id>]';

const { values } = parseArgs({
  options: { name: { type: 'string' }, workspace: { type: 'string' } },
});
const name = values.name?.trim() ?? '';
const workspaceId = values.workspace ?? DEFAULT_WORKSPACE_ID;
const url = process.env['DATABASE_URL'];

if (!url) throw new Error('DATABASE_URL must be set. See .env.example.');
if (name.length < 1 || name.length > 200)
  throw new Error(`${USAGE}\nThe name needs 1 to 200 characters.`);
if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(workspaceId)) {
  throw new Error(`${USAGE}\nThe workspace ID must be a UUID.`);
}

const { db, pool } = createDatabase(url, { max: 1 });
try {
  const found = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId));
  if (found.length === 0) throw new Error('No workspace has that ID.');
  const { key } = await insertApiKey(db, { workspaceId, name, createdBy: null });
  console.log(`New API key for workspace ${workspaceId}. It is shown only now:\n\n${key}\n`);
} finally {
  await pool.end();
}
