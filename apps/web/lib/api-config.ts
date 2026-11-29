import type { KeyObject } from 'node:crypto';
import { parsePrivateKey } from '@hookline/shared/dashboard-token';
import { localOnlyWarning, parseLocalHosts } from '@hookline/shared/local-only';

export interface ApiSettings {
  /** The API's origin, without a trailing slash. */
  baseUrl: string;
  /** Signs the tokens that tell the API which user is asking. */
  tokenKey: KeyObject;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Names that LOCAL_ONLY_HTTP_API_HOSTS lets the API's address use over plain http, such
 * as `api:3000` in Docker Compose. Empty unless set, and it can only be set while the
 * dashboard's own address is local. The name is not resolved here: wherever it leads,
 * the token goes there unencrypted, which is why this is for one machine only.
 */
function localHttpHosts(env: Readonly<Record<string, string | undefined>>) {
  return parseLocalHosts({
    variable: 'LOCAL_ONLY_HTTP_API_HOSTS',
    value: env['LOCAL_ONLY_HTTP_API_HOSTS'],
    reserved: [],
    publicVariable: 'BETTER_AUTH_URL',
    publicUrl: env['BETTER_AUTH_URL'] ?? '',
  });
}

/** What to log at startup, or undefined while the allowance is off. */
export function apiAddressWarning(env: Readonly<Record<string, string | undefined>>) {
  const hosts = localHttpHosts(env);
  if (hosts.size === 0) return undefined;
  return localOnlyWarning('LOCAL_ONLY_HTTP_API_HOSTS', [
    `The dashboard may send its tokens over plain http to: ${[...hosts].join(', ')}`,
  ]);
}

/** Fails on bad configuration. Messages never include the values. */
export function loadApiConfig(env: Readonly<Record<string, string | undefined>>): ApiSettings {
  const url = URL.parse(env['HOOKLINE_API_URL'] ?? '');
  const problems: string[] = [];
  const allowed = localHttpHosts(env);
  const isAllowedHttp = (address: URL) =>
    address.protocol === 'http:' && allowed.has(`${address.hostname}:${address.port || '80'}`);

  // A token is sent with every request, so plain http is for this machine only.
  if (!url || !(url.protocol === 'https:' || isLocalHttp(url) || isAllowedHttp(url))) {
    problems.push('HOOKLINE_API_URL: must be an https URL, or http on a loopback host');
  } else if (url.href !== `${url.origin}/`) {
    problems.push('HOOKLINE_API_URL: must be an origin, with no path, query or credentials');
  }
  let tokenKey: KeyObject | undefined;
  try {
    tokenKey = parsePrivateKey(env['DASHBOARD_TOKEN_PRIVATE_KEY'] ?? '');
  } catch {
    problems.push('DASHBOARD_TOKEN_PRIVATE_KEY: must be an Ed25519 private key, base64');
  }
  if (problems.length > 0 || !url || !tokenKey) {
    throw new Error(`Invalid dashboard configuration:\n  ${problems.join('\n  ')}`);
  }
  return { baseUrl: url.origin, tokenKey };
}

const isLocalHttp = (url: URL) => url.protocol === 'http:' && LOOPBACK.has(url.hostname);
