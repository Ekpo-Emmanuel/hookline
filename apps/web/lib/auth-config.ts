/** The settings of signing in. Used on the server only. */
import { localOnlyWarning, parseDevLogin } from '@hookline/shared/local-only';

export const MIN_SECRET_LENGTH = 32;

export interface AuthConfig {
  /** A login that reaches the auth tables and nothing else. */
  databaseUrl: string;
  /** Signs cookies. */
  secret: string;
  /** The dashboard's own origin. GitHub sends the browser back to it. */
  baseUrl: string;
  /** False only with the local development sign-in on and no GitHub settings. */
  githubEnabled: boolean;
  githubClientId: string;
  githubClientSecret: string;
  /** LOCAL_ONLY_DEV_LOGIN: sign-in without a password, for local use. */
  devLogin: boolean;
  /** The numeric IDs of the GitHub accounts that may sign in. */
  allowedGithubIds: ReadonlySet<string>;
  /** For the sign-in limits. Without it, each process counts on its own. */
  redisUrl: string | undefined;
  /** The start of the Redis keys. */
  redisPrefix: string;
  /** How many reverse proxies in front of the dashboard are trusted. 0 trusts none. */
  trustedProxyHops: number;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const GITHUB_ID = /^[1-9][0-9]*$/;

/** Fails on bad configuration. Messages never include the values. */
export function loadAuthConfig(env: Readonly<Record<string, string | undefined>>): AuthConfig {
  const value = (name: string) => env[name] ?? '';
  const problems: string[] = [];

  let devLogin = false;
  try {
    devLogin = parseDevLogin({
      value: env['LOCAL_ONLY_DEV_LOGIN'],
      publicVariable: 'BETTER_AUTH_URL',
      publicUrl: value('BETTER_AUTH_URL'),
    });
  } catch (error) {
    problems.push((error as Error).message);
  }
  // With the local sign-in on, GitHub may be left out, but only as a whole.
  const githubEnabled =
    !devLogin ||
    ['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'ALLOWED_GITHUB_IDS'].some(
      (name) => value(name) !== '',
    );

  const required = githubEnabled
    ? ['AUTH_DATABASE_URL', 'GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET']
    : ['AUTH_DATABASE_URL'];
  for (const name of required) {
    if (value(name) === '') problems.push(`${name}: is required`);
  }
  if (value('BETTER_AUTH_SECRET').length < MIN_SECRET_LENGTH) {
    problems.push(`BETTER_AUTH_SECRET: must be at least ${String(MIN_SECRET_LENGTH)} characters`);
  }

  const url = URL.parse(value('BETTER_AUTH_URL'));
  const local = url?.protocol === 'http:' && LOOPBACK.has(url.hostname);
  if (!url || !(url.protocol === 'https:' || local) || url.href !== `${url.origin}/`) {
    problems.push('BETTER_AUTH_URL: must be an https origin, or http on a loopback host');
  }

  const ids = value('ALLOWED_GITHUB_IDS')
    .split(',')
    .map((id) => id.trim())
    .filter((id) => id !== '');
  if (githubEnabled && (ids.length === 0 || !ids.every((id) => GITHUB_ID.test(id)))) {
    problems.push('ALLOWED_GITHUB_IDS: must list numeric GitHub user IDs, separated by commas');
  }

  const redisUrl = value('REDIS_URL');
  if (redisUrl !== '' && !/^rediss?:$/.test(URL.parse(redisUrl)?.protocol ?? '')) {
    problems.push('REDIS_URL: must be a redis or rediss URL');
  }
  const hops = value('TRUSTED_PROXY_HOPS');
  if (!/^([0-9]|10)?$/.test(hops)) {
    problems.push('TRUSTED_PROXY_HOPS: must be a number from 0 to 10');
  }

  if (problems.length > 0 || !url) {
    throw new Error(`Invalid dashboard configuration:\n  ${problems.join('\n  ')}`);
  }
  return {
    databaseUrl: value('AUTH_DATABASE_URL'),
    secret: value('BETTER_AUTH_SECRET'),
    baseUrl: url.origin,
    githubEnabled,
    devLogin,
    githubClientId: value('GITHUB_CLIENT_ID'),
    githubClientSecret: value('GITHUB_CLIENT_SECRET'),
    allowedGithubIds: new Set(ids),
    redisUrl: redisUrl === '' ? undefined : redisUrl,
    redisPrefix: value('QUEUE_PREFIX') || 'hookline',
    trustedProxyHops: Number(hops),
  };
}

/** What to print at startup while the local development sign-in is on. */
export function devLoginWarning(config: Pick<AuthConfig, 'devLogin' | 'baseUrl'>): string | null {
  if (!config.devLogin) return null;
  return localOnlyWarning('LOCAL_ONLY_DEV_LOGIN', [
    `Anyone who can reach this dashboard can sign in WITHOUT A PASSWORD (${config.baseUrl}).`,
    'Request headers do not keep strangers out: whoever sends a request chooses them.',
    'Publish the dashboard port on 127.0.0.1 only.',
  ]);
}
