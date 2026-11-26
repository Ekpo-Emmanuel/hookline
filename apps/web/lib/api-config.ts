import type { KeyObject } from 'node:crypto';
import { parsePrivateKey } from '@hookline/shared/dashboard-token';

export interface ApiSettings {
  /** The API's origin, without a trailing slash. */
  baseUrl: string;
  /** Signs the tokens that tell the API which user is asking. */
  tokenKey: KeyObject;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Fails on bad configuration. Messages never include the values. */
export function loadApiConfig(env: Readonly<Record<string, string | undefined>>): ApiSettings {
  const url = URL.parse(env['HOOKLINE_API_URL'] ?? '');
  const problems: string[] = [];

  // A token is sent with every request, so plain http is for this machine only.
  if (!url || !(url.protocol === 'https:' || isLocalHttp(url))) {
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
