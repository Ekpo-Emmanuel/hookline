import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifyGitHubSignature } from './github.js';

const secret = 'github-test-secret';
const body = '{"zen":"Keep it logically awesome.","note":"ünïcode"}';
const rawBody = Buffer.from(body);

const header = (signingSecret = secret) =>
  `sha256=${createHmac('sha256', signingSecret).update(body).digest('hex')}`;

const verify = (overrides: Partial<Parameters<typeof verifyGitHubSignature>[0]> = {}) =>
  verifyGitHubSignature({ rawBody, header: header(), secret, ...overrides });

const failure = (reason: string) => ({ valid: false, reason });

describe('verifyGitHubSignature', () => {
  it('accepts a valid signature', () => {
    expect(verify()).toEqual({ valid: true });
  });

  // https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries
  it("matches GitHub's documented test vector", () => {
    const result = verifyGitHubSignature({
      secret: "It's a Secret to Everybody",
      rawBody: Buffer.from('Hello, World!'),
      header: 'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17',
    });

    expect(result).toEqual({ valid: true });
  });

  it('rejects a tampered body', () => {
    const tampered = Buffer.from(body.replace('awesome', 'awful'));

    expect(verify({ rawBody: tampered })).toEqual(failure('signature_mismatch'));
  });

  it('rejects the wrong secret', () => {
    expect(verify({ header: header('other') })).toEqual(failure('signature_mismatch'));
  });

  it.each([undefined, ''])('rejects a missing header (%j)', (value) => {
    expect(verify({ header: value })).toEqual(failure('missing_header'));
  });

  it.each(['sha1=abc', header().slice('sha256='.length)])(
    'rejects the header %s without the sha256 prefix',
    (value) => {
      expect(verify({ header: value })).toEqual(failure('malformed_header'));
    },
  );

  it.each(['sha256=', 'sha256=abc', `${header()}00`])('rejects the bad digest %s', (value) => {
    expect(verify({ header: value })).toEqual(failure('signature_mismatch'));
  });

  it('refuses to verify with an empty secret', () => {
    expect(() => verify({ secret: '', header: header('') })).toThrow('empty');
  });
});
