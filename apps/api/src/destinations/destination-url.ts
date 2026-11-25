/**
 * Validation when a destination is created. This is NOT the SSRF protection: it does
 * not resolve hostnames, so a name that points at a private address passes. Phase 2
 * must check the resolved address at delivery time, before anything is sent.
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

const LOCAL_SUFFIXES = ['localhost', 'local', 'internal'];

/** Returns why the URL is not allowed, or undefined if it is allowed. */
export function destinationUrlProblem(
  value: string,
  { allowHttp }: { allowHttp: boolean },
): string | undefined {
  if (value.length > MAX_LENGTH) return `URL is longer than ${String(MAX_LENGTH)} characters`;

  // The WHATWG parser normalizes forms such as http://2130706433/ to 127.0.0.1.
  const url = URL.parse(value);
  if (!url) return 'Not a valid URL';

  if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) {
    return allowHttp ? 'URL must use http or https' : 'URL must use https';
  }
  if (url.username || url.password) return 'URL must not contain credentials';

  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  const family = isIP(host);
  if (family === 4 && blockedIpv4.check(host, 'ipv4')) return PRIVATE_ADDRESS;
  if (family === 6 && (!globalUnicastIpv6.check(host, 'ipv6') || specialIpv6.check(host, 'ipv6'))) {
    return PRIVATE_ADDRESS;
  }
  if (
    family === 0 &&
    LOCAL_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))
  ) {
    return 'URL must not use a local or internal hostname';
  }

  return undefined;
}

const PRIVATE_ADDRESS = 'URL must not use a private or reserved IP address';

function blockList(type: 'ipv4' | 'ipv6', subnets: [string, number][]): BlockList {
  const list = new BlockList();
  for (const [network, prefix] of subnets) list.addSubnet(network, prefix, type);
  return list;
}
