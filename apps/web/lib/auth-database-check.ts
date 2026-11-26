/**
 * The dashboard must connect with its limited login. With the API's database URL here
 * by mistake, everything would still work, so it is checked instead.
 */
import type pg from 'pg';

const CHECK = `
  SELECT r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolbypassrls OR EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('public', 'drizzle') AND c.relkind IN ('r', 'p', 'v', 'm')
      AND has_table_privilege(c.oid, 'SELECT, INSERT, UPDATE, DELETE')
  ) AS too_much
  FROM pg_roles r WHERE r.rolname = current_user`;

export async function assertLimitedLogin(pool: pg.Pool): Promise<void> {
  const { rows } = await pool.query<{ too_much: boolean }>(CHECK);
  if (rows[0]?.too_much !== false) {
    throw new Error(
      'AUTH_DATABASE_URL: this login can reach more than the auth tables. ' +
        'Make a limited one with `pnpm db:auth-login`.',
    );
  }
}
