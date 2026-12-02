/**
 * The rules shared by the allowances that exist only so that Hookline can run on one
 * machine with Docker Compose. Each is off unless its variable is set, names exact
 * `name:port` targets, and works only while the service's own public address is a
 * loopback one, so that a normally configured deployment refuses to start with it.
 */

export const MAX_LOCAL_HOSTS = 5;

/** One word, as a Compose service is named: no dots, so never a public domain. */
const NAME = /^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function isLoopbackUrl(value: string): boolean {
  const url = URL.parse(value);
  return url !== null && LOOPBACK_HOSTS.has(url.hostname);
}

/**
 * Parses `sink:4000,other:80` into a set of `name:port`. Throws, which stops startup,
 * on anything else, and if `publicUrl` is not a loopback address while entries are set.
 */
export function parseLocalHosts({
  variable,
  value,
  reserved,
  publicVariable,
  publicUrl,
}: {
  variable: string;
  value: string | undefined;
  /** Names that this allowance may never cover. `localhost` is always one. */
  reserved: readonly string[];
  publicVariable: string;
  publicUrl: string;
}): ReadonlySet<string> {
  const entries = (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
  if (entries.length === 0) return new Set();
  // Messages name the variable and the rule, never the value.
  if (entries.length > MAX_LOCAL_HOSTS) {
    throw new Error(`${variable}: at most ${String(MAX_LOCAL_HOSTS)} entries`);
  }
  const hosts = new Set<string>();
  for (const entry of entries) {
    const match = /^([^:]+):([1-9][0-9]{0,4})$/.exec(entry);
    const name = match?.[1] ?? '';
    if (!match || !NAME.test(name) || Number(match[2]) > 65535) {
      throw new Error(
        `${variable}: each entry must be a one-word host name and a port, such as sink:4000`,
      );
    }
    if (name === 'localhost' || reserved.includes(name)) {
      throw new Error(`${variable}: the name ${name} is reserved`);
    }
    hosts.add(`${name}:${match[2] ?? ''}`);
  }
  if (!isLoopbackUrl(publicUrl)) {
    throw new Error(
      `${variable} works only for local use: ${publicVariable} must be on ` +
        'localhost, 127.0.0.1 or [::1]',
    );
  }
  return hosts;
}

/**
 * The one user of the local development sign-in, and its workspace. Their IDs are
 * fixed. `pnpm db:seed-dev-user` creates them; nothing that serves requests does.
 */
export const LOCAL_DEV_USER = {
  id: '00000000-0000-7000-8000-0000000000de',
  name: 'Local developer',
  email: 'local-dev@hookline.invalid',
  /** Its one account, which is not a GitHub one. */
  providerId: 'local-dev',
  accountId: 'local',
} as const;

export const LOCAL_DEV_WORKSPACE = {
  id: '00000000-0000-7000-8000-000000000002',
  name: 'Local demo',
} as const;

/**
 * LOCAL_ONLY_DEV_LOGIN: off when unset or empty, on when exactly `enabled`. Anything
 * else stops startup, as does turning it on while `publicUrl` is not a loopback one.
 */
export function parseDevLogin({
  value,
  publicVariable,
  publicUrl,
}: {
  value: string | undefined;
  publicVariable: string;
  publicUrl: string;
}): boolean {
  if (value === undefined || value === '') return false;
  if (value !== 'enabled') {
    throw new Error('LOCAL_ONLY_DEV_LOGIN: leave it unset, or set it to "enabled"');
  }
  if (!isLoopbackUrl(publicUrl)) {
    throw new Error(
      `LOCAL_ONLY_DEV_LOGIN works only for local use: ${publicVariable} must be on ` +
        'localhost, 127.0.0.1 or [::1]',
    );
  }
  return true;
}

/** A warning that is hard to miss in a log. */
export function localOnlyWarning(variable: string, lines: readonly string[]): string {
  const edge = '!'.repeat(72);
  return [
    '',
    edge,
    `!! LOCAL-ONLY ALLOWANCE ENABLED: ${variable}`,
    ...lines.map((line) => `!! ${line}`),
    '!! This is for running Hookline on one machine. Never set it in a deployment.',
    edge,
  ].join('\n');
}
