/** Runs once when the server starts, so that bad configuration shows at once. */
export async function register(): Promise<void> {
  if (process.env['NEXT_RUNTIME'] !== 'nodejs') return;
  const { loadAuthConfig } = await import('./lib/auth-config');
  const { databaseUrl } = loadAuthConfig(process.env);
  const { apiAddressWarning, loadApiConfig } = await import('./lib/api-config');
  loadApiConfig(process.env);
  const warning = apiAddressWarning(process.env);
  if (warning) console.warn(warning);

  const { default: pg } = await import('pg');
  const { assertLimitedLogin } = await import('./lib/auth-database-check');
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 });
  try {
    await assertLimitedLogin(pool);
  } finally {
    await pool.end();
  }
}
