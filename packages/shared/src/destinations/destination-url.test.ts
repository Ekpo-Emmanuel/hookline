import { describe, expect, it } from 'vitest';
import {
  checkDestinationUrl,
  isBlockedAddress,
  loadTargetPolicy,
  parseAllowedPrivateTargets,
  type TargetPolicy,
} from './destination-url.js';

const strict: TargetPolicy = {
  allowHttp: false,
  allowedPrivateTargets: new Set(),
  localHosts: new Set<string>(),
  publicBaseUrl: 'https://hooks.hookline.test',
};
const development: TargetPolicy = { ...strict, allowHttp: true };

function destinationUrlProblem(url: string, policy: TargetPolicy): string | undefined {
  const result = checkDestinationUrl(url, policy);
  return result.ok ? undefined : result.problem;
}

describe('destinationUrlProblem', () => {
  it.each([
    'https://example.com/hook',
    'https://api.example.com:8443/a?b=c',
    'https://93.184.216.34/',
    'https://172.32.0.1/',
    'https://[2606:4700:4700::1111]/',
    'https://localhost.example.com/',
  ])('allows %s', (url) => {
    expect(destinationUrlProblem(url, strict)).toBeUndefined();
  });

  it('allows http only in development', () => {
    expect(destinationUrlProblem('http://example.com/', development)).toBeUndefined();
    expect(destinationUrlProblem('http://example.com/', strict)).toBe('URL must use https');
  });

  it.each(['ftp://example.com/', 'file:///etc/passwd', 'gopher://example.com/', 'example.com', ''])(
    'rejects %j in every environment',
    (url) => {
      expect(destinationUrlProblem(url, strict)).toBeDefined();
      expect(destinationUrlProblem(url, development)).toBeDefined();
    },
  );

  it.each([
    'https://127.0.0.1/',
    'https://127.8.9.10/',
    'https://10.1.2.3/',
    'https://172.16.0.1/',
    'https://172.31.255.255/',
    'https://192.168.1.1/',
    'https://100.64.0.1/',
    'https://100.100.100.200/',
    'https://169.254.169.254/latest/meta-data/',
    'https://168.63.129.16/',
    'https://0.0.0.0/',
    'https://224.0.0.1/',
    'https://255.255.255.255/',
    // Other spellings of 127.0.0.1
    'https://2130706433/',
    'https://0x7f000001/',
    'https://017700000001/',
    'https://127.1/',
    'https://127.0.0.1./',
    'https://%31%32%37.0.0.1/',
    'https://[::1]/',
    'https://[::]/',
    'https://[fc00::1]/',
    'https://[fd00:ec2::254]/',
    'https://[fe80::1]/',
    'https://[ff02::1]/',
    'https://[::ffff:127.0.0.1]/',
    'https://[::ffff:8.8.8.8]/',
    'https://[64:ff9b::7f00:1]/',
    'https://[2002:7f00:1::]/',
    'https://[2001:db8::1]/',
    'https://localhost/',
    'https://LOCALHOST./',
    'https://api.localhost/',
    'https://printer.local/',
    'https://metadata.google.internal/',
  ])('rejects %s even in development', (url) => {
    expect(destinationUrlProblem(url, strict)).toBeDefined();
    expect(destinationUrlProblem(url, development)).toBeDefined();
  });

  it.each(['https://user@example.com/', 'https://user:pass@example.com/'])(
    'rejects credentials in %s',
    (url) => {
      expect(destinationUrlProblem(url, strict)).toBe('URL must not contain credentials');
    },
  );

  it('rejects a very long URL', () => {
    expect(destinationUrlProblem(`https://example.com/${'a'.repeat(2048)}`, strict)).toBeDefined();
  });
});

describe('delivery-loop protection', () => {
  it.each([
    'https://hooks.hookline.test/i/token',
    'https://HOOKS.Hookline.Test./i/token',
    'https://hooks.hookline.test:8443/other',
    'http://hooks.hookline.test/',
  ])('rejects %s, which is on the host of PUBLIC_BASE_URL', (url) => {
    expect(destinationUrlProblem(url, development)).toBe('URL must not point at Hookline itself');
  });

  it.each(['https://hookline.test/', 'https://other.hooks.hookline.test/'])(
    'allows the different host %s',
    (url) => {
      expect(destinationUrlProblem(url, strict)).toBeUndefined();
    },
  );

  it('rejects a public IP literal that is the host of PUBLIC_BASE_URL', () => {
    const policy = { ...strict, publicBaseUrl: 'https://93.184.216.34' };

    expect(destinationUrlProblem('https://93.184.216.34/hook', policy)).toBe(
      'URL must not point at Hookline itself',
    );
  });

  it.each(['http://localhost:3000', 'http://127.0.0.1:3000'])(
    'with PUBLIC_BASE_URL %s, rejects an allowlisted target on the same port only',
    (publicBaseUrl) => {
      const policy = {
        ...strict,
        publicBaseUrl,
        allowedPrivateTargets: parseAllowedPrivateTargets('127.0.0.1:3000,127.0.0.1:4000'),
        localHosts: new Set<string>(),
      };

      expect(destinationUrlProblem('http://127.0.0.1:3000/i/x', policy)).toBe(
        'URL must not point at Hookline itself',
      );
      expect(destinationUrlProblem('http://127.0.0.1:4000/', policy)).toBeUndefined();
    },
  );
});

describe('allowed private targets', () => {
  const policy = {
    ...strict,
    allowedPrivateTargets: parseAllowedPrivateTargets(' 127.0.0.1:4000 , [::1]:4001 '),
    localHosts: new Set<string>(),
  };

  it.each(['http://127.0.0.1:4000/hook', 'http://[::1]:4001/', 'http://2130706433:4000/'])(
    'allows exactly %s, even over http',
    (url) => {
      expect(checkDestinationUrl(url, policy)).toMatchObject({ ok: true, allowlisted: true });
    },
  );

  it.each([
    'http://127.0.0.1:4001/',
    'http://127.0.0.2:4000/',
    'http://[::1]:4000/',
    'http://localhost:4000/',
    'https://169.254.169.254:4000/',
    'https://10.0.0.1:4000/',
  ])('does not allow %s', (url) => {
    expect(destinationUrlProblem(url, policy)).toBeDefined();
  });

  it.each([
    '10.0.0.1:80',
    '169.254.169.254:80',
    '0.0.0.0:80',
    '8.8.8.8:80',
    'localhost:4000',
    '127.0.0.1',
    '127.0.0.1:0',
    '127.0.0.1:70000',
    '[fd00::1]:80',
    '[::ffff:127.0.0.1]:80',
  ])('refuses the entry %s', (entry) => {
    expect(() => parseAllowedPrivateTargets(entry)).toThrow('loopback');
  });

  const load = (nodeEnv: string | undefined, allowedPrivateTargets: string | undefined) =>
    loadTargetPolicy({ nodeEnv, allowedPrivateTargets, publicBaseUrl: 'http://localhost:3000' });

  it.each(['development', 'test'])('may be set when NODE_ENV is %s', (nodeEnv) => {
    expect(load(nodeEnv, '127.0.0.1:4000').allowedPrivateTargets.size).toBe(1);
  });

  it.each(['production', 'staging', 'Test', '', undefined])(
    'stops startup when NODE_ENV is %j',
    (nodeEnv) => {
      expect(() => load(nodeEnv, '127.0.0.1:4000')).toThrow('development or test');
    },
  );

  it('may be empty or unset anywhere', () => {
    expect(load('production', '').allowedPrivateTargets.size).toBe(0);
    expect(load(undefined, undefined).allowedPrivateTargets.size).toBe(0);
  });

  it('does not turn on http outside development', () => {
    expect(load('test', '127.0.0.1:4000').allowHttp).toBe(false);
  });
});

describe('isBlockedAddress', () => {
  it.each(['127.0.0.1', '10.0.0.1', '169.254.169.254', '::1', 'fe80::1', 'not-an-address', ''])(
    'blocks %j',
    (address) => {
      expect(isBlockedAddress(address)).toBe(true);
    },
  );

  it.each(['93.184.216.34', '2606:4700:4700::1111'])('allows %s', (address) => {
    expect(isBlockedAddress(address)).toBe(false);
  });
});
