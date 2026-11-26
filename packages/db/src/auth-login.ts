/**
 * The login that the dashboard connects with. The migration makes the group role
 * `hookline_auth`, which can reach the `auth` schema only. A password does not belong
 * in a migration, so this makes a login that is a member of that role.
 */
import pg from 'pg';

export const AUTH_GROUP_ROLE = 'hookline_auth';

const ROLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

/**
 * Creates the login, or gives an existing one this password. It refuses to touch a role
 * that can do more than the dashboard should, such as the one migrations run as.
 */
export async function createAuthLogin(
  adminUrl: string,
  { name, password }: { name: string; password: string },
): Promise<void> {
  if (!ROLE_NAME.test(name) || name === AUTH_GROUP_ROLE) {
    throw new Error(`The login name must be a plain role name other than ${AUTH_GROUP_ROLE}`);
  }
  if (password.length < 16) throw new Error('The password needs at least 16 characters');

  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    const { rows } = await client.query<{ elevated: boolean; self: boolean; groups: string[] }>(
      `SELECT r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolbypassrls
                OR r.rolreplication AS elevated,
              r.rolname = current_user AS self,
              ARRAY(SELECT g.rolname::text FROM pg_auth_members m
                    JOIN pg_roles g ON g.oid = m.roleid WHERE m.member = r.oid) AS groups
       FROM pg_roles r WHERE r.rolname = $1`,
      [name],
    );
    const [existing] = rows;
    if (
      existing &&
      (existing.elevated || existing.self || existing.groups.some((g) => g !== AUTH_GROUP_ROLE))
    ) {
      throw new Error(`The role ${name} can do more than the dashboard should. Use another name.`);
    }
    const role = client.escapeIdentifier(name);
    if (!existing) await client.query(`CREATE ROLE ${role}`);
    // DDL takes no parameters, so the password is quoted as a literal.
    await client.query(`ALTER ROLE ${role} LOGIN PASSWORD ${client.escapeLiteral(password)}`);
    await client.query(`GRANT ${AUTH_GROUP_ROLE} TO ${role}`);
  } finally {
    await client.end();
  }
}
