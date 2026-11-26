/**
 * Payloads, headers and response snippets can come from anyone. Pages render them as
 * text only: React escapes them, and nothing turns them into HTML or links. These
 * helpers limit their size and make invisible characters visible.
 */

export const BODY_LIMIT_BYTES = 256 * 1024;
/** Deeper or larger documents are shown only as stored. */
export const MAX_FORMAT_DEPTH = 64;
export const MAX_FORMATTED_CHARS = 1024 * 1024;

// Control characters except tab, line feed and carriage return, and the characters that
// are invisible or reorder text, which can make a value read as something else.
const HIDDEN =
  // eslint-disable-next-line no-control-regex -- finding control characters is the point
  /[\u0000-\u0008\u000B-\u000C\u000E-\u001F\u007F-\u009F\u061C\u200B\u200E-\u200F\u2028-\u202E\u2060\u2066-\u2069\uFEFF]/g;

/** Replaces each hidden character with its code point, as in ⟨U+202E⟩. */
export const visible = (text: string) =>
  text.replace(
    HIDDEN,
    (character) => `⟨U+${character.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}⟩`,
  );

export interface BodyView {
  totalBytes: number;
  truncated: boolean;
  /** False when the shown bytes are not UTF-8: some are then shown as U+FFFD. */
  utf8: boolean;
  text: string;
  /** Present for a complete JSON document that is not too deep or large. */
  formatted?: string;
}

export function bodyView(base64: string): BodyView {
  const bytes = Buffer.from(base64, 'base64');
  const shown = bytes.subarray(0, BODY_LIMIT_BYTES);
  const truncated = bytes.length > shown.length;
  const { text, utf8 } = decode(shown, truncated);
  const formatted = utf8 && !truncated ? formatJson(text) : undefined;
  return {
    totalBytes: bytes.length,
    truncated,
    utf8,
    text: visible(text),
    ...(formatted === undefined ? {} : { formatted: visible(formatted) }),
  };
}

function decode(bytes: Uint8Array, truncated: boolean) {
  try {
    // With stream, a character that the cut split in half is left out, not refused.
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    return { text: decoder.decode(bytes, { stream: truncated }), utf8: true };
  } catch {
    return { text: new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes), utf8: false };
  }
}

/**
 * Adds line breaks and indentation to a JSON document and changes nothing else.
 * Parsing and serializing it would round large numbers and drop repeated keys.
 *
 * Returns nothing for text that is not JSON, and for documents whose indented form
 * would be huge: its size grows with the square of the nesting depth.
 */
export function formatJson(text: string): string | undefined {
  if (!isJson(text)) return undefined;
  let output = '';
  let depth = 0;
  const newLine = () => `\n${'  '.repeat(depth)}`;
  // Strings, punctuation, and everything else up to the next of either.
  // The string pattern is unrolled, so that a very long string cannot exhaust the engine.
  const tokens = /"[^"\\]*(?:\\.[^"\\]*)*"|[{}[\],:]|[^\s{}[\],:"]+/g;
  let previous = '';
  for (const [token] of text.matchAll(tokens)) {
    const opened = previous === '{' || previous === '[';
    if (token === '}' || token === ']') {
      depth -= 1;
      output += opened ? token : `${newLine()}${token}`;
    } else {
      if (opened) output += newLine();
      if (token === '{' || token === '[') {
        depth += 1;
        if (depth > MAX_FORMAT_DEPTH) return undefined;
        output += token;
      } else if (token === ',') {
        output += `,${newLine()}`;
      } else {
        output += token === ':' ? ': ' : token;
      }
    }
    previous = token;
    if (output.length > MAX_FORMATTED_CHARS) return undefined;
  }
  return output;
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** Provider signature headers, which are hidden until asked for. */
export const isSignatureHeader = (name: string) => /signature/i.test(name);
