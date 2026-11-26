import { describe, expect, it } from 'vitest';
import {
  BODY_LIMIT_BYTES,
  bodyView,
  formatJson,
  isSignatureHeader,
  MAX_FORMAT_DEPTH,
  MAX_FORMATTED_CHARS,
  visible,
} from './untrusted';

const encode = (value: string | Uint8Array) => Buffer.from(value).toString('base64');
const char = (code: number) => String.fromCharCode(code);

describe('hidden characters', () => {
  it.each([0x00, 0x08, 0x0b, 0x1b, 0x7f, 0x85, 0x200b, 0x200f, 0x2028, 0x202e, 0x2066, 0xfeff])(
    'shows code point %i as text',
    (code) => {
      const hex = code.toString(16).toUpperCase().padStart(4, '0');

      expect(visible(`a${char(code)}b`)).toBe(`a⟨U+${hex}⟩b`);
    },
  );

  it('leaves line breaks, tabs, other scripts and joined emoji alone', () => {
    const text = `a\tb\r\nc é 中 ${String.fromCodePoint(0x1f469, 0x200d, 0x1f4bb)}`;

    expect(visible(text)).toBe(text);
  });
});

describe('the body view', () => {
  it('is cut at 256 KiB', () => {
    expect(BODY_LIMIT_BYTES).toBe(262_144);

    const whole = bodyView(encode('a'.repeat(BODY_LIMIT_BYTES)));
    const cut = bodyView(encode(`${'a'.repeat(BODY_LIMIT_BYTES)}TAIL`));

    expect(whole).toMatchObject({ truncated: false, totalBytes: BODY_LIMIT_BYTES });
    expect(cut).toMatchObject({ truncated: true, totalBytes: BODY_LIMIT_BYTES + 4 });
    expect(cut.text).toBe('a'.repeat(BODY_LIMIT_BYTES));
  });

  it('counts bytes, and leaves out a character that the cut splits', () => {
    const view = bodyView(encode(`${'a'.repeat(BODY_LIMIT_BYTES - 1)}é${'b'.repeat(10)}`));

    expect(view).toMatchObject({ utf8: true, truncated: true });
    expect(view.text).toBe('a'.repeat(BODY_LIMIT_BYTES - 1));
  });

  it('does not format a cut body', () => {
    const view = bodyView(encode(`"${'a'.repeat(BODY_LIMIT_BYTES)}"`));

    expect(view.formatted).toBeUndefined();
  });

  it('says when the bytes are not UTF-8', () => {
    const view = bodyView(encode(new Uint8Array([0x7b, 0x00, 0xff, 0x7d])));

    expect(view).toEqual({ totalBytes: 4, truncated: false, utf8: false, text: '{⟨U+0000⟩�}' });
  });

  it('handles an empty body', () => {
    expect(bodyView('')).toEqual({ totalBytes: 0, truncated: false, utf8: true, text: '' });
  });

  it('keeps markup as plain characters', () => {
    const markup = '<img src=x onerror=alert(1)><script>alert(2)</script>';

    expect(bodyView(encode(markup)).text).toBe(markup);
  });

  it('shows hidden characters in the formatted view too', () => {
    const view = bodyView(encode(`{"a":"${char(0x202e)}"}`));

    expect(view.formatted).toBe('{\n  "a": "⟨U+202E⟩"\n}');
  });
});

describe('JSON formatting', () => {
  it('adds only line breaks and spaces', () => {
    const stored = '{"id":12345678901234567890,"a":1.50,"a":[true,null,{}],"s":"x, {y}: \\"z\\" "}';

    const formatted = formatJson(stored);

    // Parsing and serializing would have rounded the number and dropped a key.
    expect(formatted).toBe(
      [
        '{',
        '  "id": 12345678901234567890,',
        '  "a": 1.50,',
        '  "a": [',
        '    true,',
        '    null,',
        '    {}',
        '  ],',
        '  "s": "x, {y}: \\"z\\" "',
        '}',
      ].join('\n'),
    );
  });

  it('refuses what is not JSON', () => {
    expect(formatJson('{"a":}')).toBeUndefined();
    expect(formatJson('<xml/>')).toBeUndefined();
  });

  const nested = (depth: number) => `${'['.repeat(depth)}${']'.repeat(depth)}`;

  it('refuses deep nesting, whose indented form grows with the square of the depth', () => {
    expect(formatJson(nested(MAX_FORMAT_DEPTH))).toBeDefined();
    expect(formatJson(nested(MAX_FORMAT_DEPTH + 1))).toBeUndefined();
    expect(formatJson(nested(100_000))).toBeUndefined();
  });

  it('refuses a result over the size limit', () => {
    // Shallow enough, but every item gets its own long indented line.
    const many = `${'['.repeat(60)}${Array(20_000).fill(1).join(',')}${']'.repeat(60)}`;

    expect(many.length).toBeLessThan(BODY_LIMIT_BYTES);
    expect(MAX_FORMATTED_CHARS).toBe(1_048_576);
    expect(formatJson(many)).toBeUndefined();
  });

  it('takes a very long string', () => {
    const long = JSON.stringify('a\\'.repeat(100_000));

    expect(formatJson(long)).toBe(long);
  });
});

describe('signature headers', () => {
  it.each(['stripe-signature', 'x-hub-signature', 'x-hub-signature-256', 'X-Signature'])(
    'include %s',
    (name) => {
      expect(isSignatureHeader(name)).toBe(true);
    },
  );

  it('do not include ordinary headers', () => {
    expect(isSignatureHeader('content-type')).toBe(false);
    expect(isSignatureHeader('x-github-delivery')).toBe(false);
  });
});
