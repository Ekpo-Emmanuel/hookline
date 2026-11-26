export const MIN_ADMIN_KEY_LENGTH = 32;

export interface ApiConfig {
  /** The API's origin, without a trailing slash. */
  baseUrl: string;
  adminKey: string;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Fails on bad configuration. Messages never include the values. */
export function loadApiConfig(env: Readonly<Record<string, string | undefined>>): ApiConfig {
  const adminKey = env['ADMIN_API_KEY'] ?? '';
  const url = URL.parse(env['HOOKLINE_API_URL'] ?? '');
  const problems: string[] = [];

  // The key is sent with every request, so plain http is for this machine only.
  if (!url || !(url.protocol === 'https:' || isLocalHttp(url))) {
    problems.push('HOOKLINE_API_URL: must be an https URL, or http on a loopback host');
  } else if (url.href !== `${url.origin}/`) {
    problems.push('HOOKLINE_API_URL: must be an origin, with no path, query or credentials');
  }
  if (adminKey.length < MIN_ADMIN_KEY_LENGTH) {
    problems.push(`ADMIN_API_KEY: must be at least ${String(MIN_ADMIN_KEY_LENGTH)} characters`);
  }
  if (problems.length > 0 || !url) {
    throw new Error(`Invalid dashboard configuration:\n  ${problems.join('\n  ')}`);
  }
  return { baseUrl: url.origin, adminKey };
}

const isLocalHttp = (url: URL) => url.protocol === 'http:' && LOOPBACK.has(url.hostname);
