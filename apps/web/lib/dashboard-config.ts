export const MIN_PASSWORD_LENGTH = 16;
export const MIN_SECRET_LENGTH = 32;

export interface DashboardConfig {
  password: string;
  sessionSecret: string;
}

/** Fails on bad configuration. Messages never include the values. */
export function loadDashboardConfig(
  env: Readonly<Record<string, string | undefined>>,
): DashboardConfig {
  const password = env['DASHBOARD_PASSWORD'] ?? '';
  const sessionSecret = env['DASHBOARD_SESSION_SECRET'] ?? '';
  const problems: string[] = [];
  if (password.length < MIN_PASSWORD_LENGTH) {
    problems.push(`DASHBOARD_PASSWORD: must be at least ${String(MIN_PASSWORD_LENGTH)} characters`);
  }
  if (sessionSecret.length < MIN_SECRET_LENGTH) {
    problems.push(
      `DASHBOARD_SESSION_SECRET: must be at least ${String(MIN_SECRET_LENGTH)} characters`,
    );
  }
  if (password !== '' && password === sessionSecret) {
    problems.push('DASHBOARD_SESSION_SECRET: must differ from DASHBOARD_PASSWORD');
  }
  if (problems.length > 0) {
    throw new Error(`Invalid dashboard configuration:\n  ${problems.join('\n  ')}`);
  }
  return { password, sessionSecret };
}
