/**
 * Which destination URLs and addresses are allowed. Node only.
 *
 * `checkDestinationUrl` looks at the URL alone and resolves nothing, so on its own it
 * is NOT SSRF protection. The delivery worker also checks every resolved address with
 * `isBlockedAddress` before it connects.
 */
import { BlockList, isIP } from 'node:net';

const MAX_LENGTH = 2048;

const blockedIpv4 = blockList('ipv4', [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['168.63.129.16', 32], // Azure platform endpoint
  ['169.254.0.0', 16], // link-local, including cloud metadata
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24], // 6to4 relay
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved and broadcast
]);

// IPv6 is an allow list: only global unicast, minus the special blocks inside it. This
// excludes loopback, unique local, link-local, multicast, IPv4-mapped and NAT64.
const globalUnicastIpv6 = blockList('ipv6', [['2000::', 3]]);
const specialIpv6 = blockList('ipv6', [
  ['2001::', 23], // IETF protocol assignments, including Teredo
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4, which embeds an IPv4 address
  ['3fff::', 20], // documentation
]);

const loopbackIpv4 = blockList('ipv4', [['127.0.0.0', 8]]);
const loopbackIpv6 = blockList('ipv6', [['::1', 128]]);

const LOCAL_SUFFIXES = ['localhost', 'local', 'internal'];

/** Environments in which a local test receiver may be allowed. */
const LOCAL_TARGET_ENVIRONMENTS = new Set(['development', 'test']);

export interface TargetPolicy {
  /** True only in development. Allowlisted local targets may use http regardless. */
  allowHttp: boolean;
  /** Exact `ip:port` loopback targets, as `parseAllowedPrivateTargets` returns them. */
  allowedPrivateTargets: ReadonlySet<string>;
  /** Hookline's own public URL. Destinations on its host would loop. */
  publicBaseUrl: string;
}

export function loadTargetPolicy(settings: {
  nodeEnv: string | undefined;
  allowedPrivateTargets: string | undefined;
  publicBaseUrl: string;
}): TargetPolicy {
  const list = settings.allowedPrivateTargets ?? '';
  if (list !== '' && !LOCAL_TARGET_ENVIRONMENTS.has(settings.nodeEnv ?? '')) {
    throw new Error(
      'DELIVERY_ALLOWED_PRIVATE_TARGETS may only be set when NODE_ENV is development or test',
    );
  }
  return {
    allowHttp: settings.nodeEnv === 'development',
    allowedPrivateTargets: parseAllowedPrivateTargets(list),
    publicBaseUrl: settings.publicBaseUrl,
  };
}

/** Parses `127.0.0.1:4000,[::1]:4000`. Loopback addresses with explicit ports only. */
export function parseAllowedPrivateTargets(value: string): Set<string> {
  const targets = new Set<string>();
  for (const entry of value.split(',').map((item) => item.trim())) {
    if (entry === '') continue;
    const match = /^(?:\[([0-9a-f:]+)\]|([\d.]+)):(\d{1,5})$/i.exec(entry);
    const address = match?.[1] ?? match?.[2] ?? '';
    const port = Number(match?.[3]);
    const family = isIP(address);
    if (family === 0 || port < 1 || port > 65535 || !isLoopback(address, family)) {
      throw new Error(
        'DELIVERY_ALLOWED_PRIVATE_TARGETS entries must be a loopback IP address and a port',
      );
    }
    const { hostname } = new URL(family === 6 ? `http://[${address}]` : `http://${address}`);
    targets.add(targetKey(stripHost(hostname), port));
  }
  return targets;
}

/** True for any address that a destination must never reach. */
export function isBlockedAddress(address: string): boolean {
  switch (isIP(address)) {
    case 4:
      return blockedIpv4.check(address, 'ipv4');
    case 6:
      return !globalUnicastIpv6.check(address, 'ipv6') || specialIpv6.check(address, 'ipv6');
    default:
      return true;
  }
}

export type DestinationUrlCheck =
  | { ok: false; problem: string }
  | {
      ok: true;
      url: URL;
      /** Without brackets or a trailing dot. */
      host: string;
      /** 4 or 6 for an IP literal, 0 for a hostname. */
      family: number;
      port: number;
      /** An explicitly allowed local target. Never true for a hostname. */
      allowlisted: boolean;
    };

export function checkDestinationUrl(value: string, policy: TargetPolicy): DestinationUrlCheck {
  const refuse = (problem: string) => ({ ok: false as const, problem });
  if (value.length > MAX_LENGTH) {
    return refuse(`URL is longer than ${String(MAX_LENGTH)} characters`);
  }

  // The WHATWG parser normalizes forms such as http://2130706433/ to 127.0.0.1.
  const url = URL.parse(value);
  if (!url) return refuse('Not a valid URL');
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return refuse(policy.allowHttp ? 'URL must use http or https' : 'URL must use https');
  }

  const host = stripHost(url.hostname);
  const family = isIP(host);
  const port = portOf(url);
  const allowlisted = family !== 0 && policy.allowedPrivateTargets.has(targetKey(host, port));

  if (url.protocol === 'http:' && !policy.allowHttp && !allowlisted) {
    return refuse('URL must use https');
  }
  if (url.username || url.password) return refuse('URL must not contain credentials');
  if (pointsAtHookline(host, port, allowlisted, new URL(policy.publicBaseUrl))) {
    return refuse('URL must not point at Hookline itself');
  }
  if (!allowlisted) {
    if (family !== 0 && isBlockedAddress(host)) {
      return refuse('URL must not use a private or reserved IP address');
    }
    if (
      family === 0 &&
      LOCAL_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))
    ) {
      return refuse('URL must not use a local or internal hostname');
    }
  }

  return { ok: true, url, host, family, port, allowlisted };
}

/**
 * Delivery-loop protection. The port is ignored, because another port or scheme on the
 * same host can still reach Hookline. The exception is an allowlisted local receiver on
 * a different port. Other names or addresses of Hookline's host are not detected.
 */
function pointsAtHookline(
  host: string,
  port: number,
  allowlisted: boolean,
  publicBaseUrl: URL,
): boolean {
  const publicHost = stripHost(publicBaseUrl.hostname);
  const samePort = port === portOf(publicBaseUrl);
  if (allowlisted) {
    // "localhost" and loopback literals are the same machine.
    const publicIsLocal = publicHost === 'localhost' || isLoopback(publicHost, isIP(publicHost));
    return samePort && (host === publicHost || publicIsLocal);
  }
  return host === publicHost;
}

const stripHost = (hostname: string) => hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '');

const portOf = (url: URL) => Number(url.port || (url.protocol === 'https:' ? 443 : 80));

const targetKey = (host: string, port: number) => `${host}:${String(port)}`;

function isLoopback(address: string, family: number): boolean {
  if (family === 4) return loopbackIpv4.check(address, 'ipv4');
  return family === 6 && loopbackIpv6.check(address, 'ipv6');
}

function blockList(type: 'ipv4' | 'ipv6', subnets: [string, number][]): BlockList {
  const list = new BlockList();
  for (const [network, prefix] of subnets) list.addSubnet(network, prefix, type);
  return list;
}
