/** Runs once when the server starts, so that bad configuration shows at once. */
export async function register(): Promise<void> {
  if (process.env['NEXT_RUNTIME'] !== 'nodejs') return;
  const { loadDashboardConfig } = await import('./lib/dashboard-config');
  loadDashboardConfig(process.env);
  const { loadApiConfig } = await import('./lib/api-config');
  loadApiConfig(process.env);
}
