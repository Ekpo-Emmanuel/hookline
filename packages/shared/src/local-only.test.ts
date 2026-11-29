import { describe, expect, it } from 'vitest';
import { isLoopbackUrl, localOnlyWarning, parseDevLogin, parseLocalHosts } from './local-only.js';

const parse = (value: string | undefined, publicUrl = 'http://localhost:3000') =>
  parseLocalHosts({
    variable: 'THE_VARIABLE',
    value,
    reserved: ['postgres', 'metadata'],
    publicVariable: 'THE_PUBLIC_URL',
    publicUrl,
  });

describe('parseLocalHosts', () => {
  it.each([undefined, '', '  ', ' , '])('is empty for %j, whatever the public address', (value) => {
    expect(parse(value, 'https://hooks.example.com').size).toBe(0);
  });

  it('reads exact name and port pairs', () => {
    expect([...parse(' sink:4000 , other-2:80 ')]).toEqual(['sink:4000', 'other-2:80']);
  });

  it.each([
    'sink',
    'sink:',
    ':4000',
    'sink:0',
    'sink:65536',
    'sink:04000',
    'sink:4000/path',
    'http://sink:4000',
    'user@sink:4000',
    'sink.example.com:4000',
    'sink.:4000',
    'sink.internal:4000',
    'metadata.google.internal:80',
    '127.0.0.1:4000',
    '10.0.0.5:4000',
    '[::1]:4000',
    '2130706433:80',
    '0x7f000001:80',
    '*:4000',
    'si*:4000',
    'sink:*',
    'Sink:4000',
    '-sink:4000',
    'sink-:4000',
    'sink_a:4000',
    `${'a'.repeat(64)}:80`,
    'sink:4000,not valid',
  ])('refuses %j', (value) => {
    expect(() => parse(value)).toThrow('THE_VARIABLE');
  });

  it.each(['localhost:4000', 'postgres:5432', 'metadata:80'])('refuses the name in %j', (value) => {
    expect(() => parse(value)).toThrow('is reserved');
  });

  it('refuses more than five entries', () => {
    const six = Array.from({ length: 6 }, (_, i) => `s${String(i)}:80`).join(',');
    expect(() => parse(six)).toThrow('at most 5');
  });

  it.each([
    'https://hooks.example.com',
    'http://192.168.1.10:3000',
    'http://0.0.0.0:3000',
    'http://localhost.example.com',
    'http://127.0.0.2:3000',
    'not a url',
    '',
  ])('refuses to work while the public address is %j', (publicUrl) => {
    expect(() => parse('sink:4000', publicUrl)).toThrow('THE_PUBLIC_URL must be on');
  });

  it.each(['http://localhost:3000', 'http://127.0.0.1:3001', 'http://[::1]:3000'])(
    'works while the public address is %s',
    (publicUrl) => {
      expect(parse('sink:4000', publicUrl).size).toBe(1);
      expect(isLoopbackUrl(publicUrl)).toBe(true);
    },
  );

  it('does not repeat the value in an error', () => {
    expect(() => parse('secret-host.example.com:1')).not.toThrow(/secret-host/);
  });
});

describe('parseDevLogin', () => {
  const dev = (value: string | undefined, publicUrl = 'http://127.0.0.1:3001') =>
    parseDevLogin({ value, publicVariable: 'THE_PUBLIC_URL', publicUrl });

  it.each([undefined, ''])('is off for %j, whatever the public address', (value) => {
    expect(dev(value, 'https://dashboard.example.com')).toBe(false);
  });

  it('is on only for the word enabled', () => {
    expect(dev('enabled')).toBe(true);
  });

  it.each(['true', '1', 'yes', 'on', 'Enabled', 'ENABLED', ' enabled', 'enabled ', 'disabled'])(
    'stops startup for %j rather than guessing',
    (value) => {
      expect(() => dev(value)).toThrow('set it to "enabled"');
    },
  );

  it.each([
    'https://dashboard.example.com',
    'http://192.168.1.4:3001',
    'http://0.0.0.0:3001',
    'http://localhost.example.com',
    '',
  ])('stops startup while the public address is %j', (publicUrl) => {
    expect(() => dev('enabled', publicUrl)).toThrow('THE_PUBLIC_URL must be on');
  });
});

describe('localOnlyWarning', () => {
  it('names the variable and says what it allows', () => {
    const text = localOnlyWarning('THE_VARIABLE', ['Allows sink:4000.']);

    expect(text).toContain('LOCAL-ONLY ALLOWANCE ENABLED: THE_VARIABLE');
    expect(text).toContain('!! Allows sink:4000.');
    expect(text).toContain('Never set it in a deployment.');
  });
});
