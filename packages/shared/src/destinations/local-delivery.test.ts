import { describe, expect, it } from 'vitest';
import {
  checkDestinationUrl,
  isBlockedAddress,
  isLocalNetworkAddress,
  loadTargetPolicy,
  type LocalInterface,
  RESERVED_DELIVERY_HOSTS,
} from './destination-url.js';

/** As in the images: production, with nothing local allowed unless named. */
const production = (localDeliveryHosts?: string, publicBaseUrl = 'http://localhost:3000') =>
  loadTargetPolicy({
    nodeEnv: 'production',
    allowedPrivateTargets: undefined,
    localDeliveryHosts,
    publicBaseUrl,
  });

describe('with LOCAL_ONLY_DELIVERY_HOSTS unset', () => {
  const policy = production();

  it('allows nothing local', () => {
    expect(policy.localHosts.size).toBe(0);
    expect(policy.allowHttp).toBe(false);
  });

  it.each([
    'http://sink:4000/hook',
    'http://api:3000/sources',
    'http://localhost:4000/hook',
    'https://localhost/hook',
    'https://127.0.0.1/hook',
    'https://10.0.0.5/hook',
    'https://172.18.0.2/hook',
    'https://192.168.1.1/hook',
    'https://169.254.169.254/latest/meta-data',
    'https://[::1]/hook',
    'https://[fd00:ec2::254]/hook',
    'https://metadata.google.internal/hook',
  ])('refuses %s', (url) => {
    const result = checkDestinationUrl(url, policy);

    expect(result.ok).toBe(false);
  });

  it('treats a one-word https name as any name, to be judged by its addresses', () => {
    expect(checkDestinationUrl('https://sink:4000/hook', policy)).toMatchObject({
      ok: true,
      localHost: false,
    });
  });
});

describe('with sink:4000 allowed', () => {
  const policy = production('sink:4000');

  it.each(['http://sink:4000/hook', 'https://sink:4000/hook', 'http://SINK:4000/'])(
    'accepts %s as a local name',
    (url) => {
      expect(checkDestinationUrl(url, policy)).toMatchObject({ ok: true, localHost: true });
    },
  );

  it.each([
    'http://sink/hook',
    'http://sink:4001/hook',
    'http://sink:80/hook',
    'http://sink2:4000/hook',
    'http://sin:4000/hook',
    'http://sink.:4000/hook',
    'http://sink.example.com:4000/hook',
    'http://api:3000/hook',
    'http://postgres:5432/',
    'http://redis:6379/',
    'http://127.0.0.1:4000/hook',
    'http://172.18.0.2:4000/hook',
    'http://169.254.169.254:4000/',
    'http://user:pass@sink:4000/hook',
    'ftp://sink:4000/hook',
  ])('still refuses %s', (url) => {
    expect(checkDestinationUrl(url, policy).ok).toBe(false);
  });

  it('gives no other name the exception', () => {
    expect(checkDestinationUrl('https://other:4000/hook', policy)).toMatchObject({
      ok: true,
      localHost: false,
    });
  });

  it('allows plain http for nothing else', () => {
    expect(checkDestinationUrl('http://example.com/hook', policy).ok).toBe(false);
  });
});

describe('loading the allowance', () => {
  it.each(RESERVED_DELIVERY_HOSTS)('never covers %s', (name) => {
    expect(() => production(`${name}:80`)).toThrow('reserved');
  });

  it('refuses to start with a public address that is not local', () => {
    expect(() => production('sink:4000', 'https://hooks.example.com')).toThrow(
      'PUBLIC_BASE_URL must be on',
    );
  });
});

describe('isLocalNetworkAddress', () => {
  /** A container on a Compose network, with loopback. */
  const container: LocalInterface[] = [
    { cidr: '127.0.0.1/8', internal: true },
    { cidr: '::1/128', internal: true },
    { cidr: '172.18.0.3/16', internal: false },
    { cidr: 'fd12:3456:789a::3/64', internal: false },
    { cidr: 'fe80::1/64', internal: false },
    { cidr: 'fd00:ec2::3/64', internal: false },
    { cidr: null, internal: false },
  ];

  it.each(['172.18.0.2', '172.18.255.254', 'fd12:3456:789a::2'])('accepts %s', (address) => {
    expect(isLocalNetworkAddress(address, container)).toBe(true);
    // The same address is blocked for every other destination.
    expect(isBlockedAddress(address)).toBe(true);
  });

  it.each([
    ['a private network that is not attached', '172.19.0.2'],
    ['a home network', '192.168.1.20'],
    ['another unique local network', 'fd99::2'],
    ['loopback', '127.0.0.1'],
    ['IPv6 loopback', '::1'],
    ['cloud metadata', '169.254.169.254'],
    ['cloud metadata in the unique local range, even if attached', 'fd00:ec2::254'],
    ['link-local, even if attached', 'fe80::2'],
    ['carrier-grade NAT', '100.100.100.200'],
    ['a public address', '93.184.216.34'],
    ['a public IPv6 address', '2606:2800:220:1::1'],
    ['an IPv4-mapped address', '::ffff:172.18.0.2'],
    ['the unspecified address', '0.0.0.0'],
    ['a name', 'sink'],
    ['nothing', ''],
  ])('refuses %s', (_what, address) => {
    expect(isLocalNetworkAddress(address, container)).toBe(false);
  });

  it('refuses a public address even on an attached public subnet', () => {
    const publicHost = [{ cidr: '93.184.216.1/24', internal: false }];
    expect(isLocalNetworkAddress('93.184.216.34', publicHost)).toBe(false);
  });

  it('refuses a private address on an internal interface only', () => {
    const only = [{ cidr: '10.0.0.1/8', internal: true }];
    expect(isLocalNetworkAddress('10.0.0.2', only)).toBe(false);
  });
});
