import { describe, expect, it } from 'vitest';
import { destinationUrlProblem } from './destination-url.js';

const strict = { allowHttp: false };
const development = { allowHttp: true };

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
