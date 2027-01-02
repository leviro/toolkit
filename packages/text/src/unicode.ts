/**
 * Unicode escape decoding.
 *
 * Turns `\uXXXX` escape sequences — the form JSON and API payloads use when
 * they cannot carry raw non-ASCII — into the characters they denote. Arabic
 * is the primary use case (JSON routinely ships Arabic as
 * `\u0627\u0633...`), but the function is script-agnostic.
 */
import {
  enforceOutputChars,
  enforceTextChars,
  type LegacyLimitOptions,
  requireBooleanOption,
  requireString,
  resolveLegacyLimits,
} from './limits.js';

const UNICODE_ESCAPE = /\\u([0-9a-fA-F]{4})/g;

export interface DecodeUnicodeEscapesOptions extends LegacyLimitOptions {
  /**
   * Also decode JS/JSON string escapes beyond `\uXXXX`: `\xXX`, `\n`, `\t`,
   * `\r` (removed), `\/`, `\"`, `\'`, and `\\`. Default `false`.
   */
  jsEscapes?: boolean;
}

/** Internal helper shared with `decodeText`. */
export function decodeJsEscapesRaw(text: string): string {
  if (!text.includes('\\')) return text;
  return text
    .replace(/\\u([0-9a-f]{4})/gi, (_match, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    )
    .replace(/\\x([0-9a-f]{2})/gi, (_match, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    )
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, '\t')
    .replace(/\\r/g, '')
    .replace(/\\\//g, '/')
    .replace(/\\"/g, '"')
    .replace(/\\'/g, "'")
    .replace(/\\\\/g, '\\');
}

/**
 * Replace `\uXXXX` escape sequences with the characters they denote, and
 * optionally decode JS/JSON string escapes when `{ jsEscapes: true }` is set.
 *
 *     decodeUnicodeEscapes('"\\u0627\\u0633\\u0627\\u0645\\u0629"')
 *     // => '"أسامة"'
 *     decodeUnicodeEscapes('a\\nb\\x21\\/', { jsEscapes: true })
 *     // => 'a\nb!/'
 *
 * Semantics:
 *
 * - By default (`jsEscapes: false`), only the four-hex-digit `\uXXXX` form is
 *   decoded. `\u{627}`, `\x41`, and malformed escapes like `\u06` or `\uZZZZ`
 *   are left exactly as written.
 * - With `jsEscapes: true`, `\uXXXX`, `\xXX`, `\n`, `\t`, `\r` (dropped),
 *   `\/`, `\"`, `\'`, and `\\` are decoded in that order.
 * - Adjacent surrogate escapes (`\ud83d\ude00`) combine into the astral
 *   character, because each `String.fromCharCode` result is concatenated.
 * - Lone surrogates (`\ud83d` with no partner) stay lone; JS strings hold
 *   them without complaint.
 * - Escapes inside what looks like code are decoded too — this function does
 *   not parse, it only unescapes.
 *
 * The scan is linear; no regex has nested quantifiers or quadratic backtracking.
 */
export function decodeUnicodeEscapes(text: string, options?: DecodeUnicodeEscapesOptions): string {
  requireString(text, 'text');
  const limits = resolveLegacyLimits(options, 'decodeUnicodeEscapes');
  const jsEscapes = requireBooleanOption(options?.jsEscapes, 'jsEscapes', false);
  enforceTextChars(text, limits, 'decodeUnicodeEscapes input');
  if (jsEscapes) {
    const out = decodeJsEscapesRaw(text);
    enforceOutputChars(out.length, limits, 'decodeUnicodeEscapes output');
    return out;
  }
  if (!text.includes('\\u')) {
    enforceOutputChars(text.length, limits, 'decodeUnicodeEscapes output');
    return text;
  }
  const chunks: string[] = [];
  let outChars = 0;
  let last = 0;
  UNICODE_ESCAPE.lastIndex = 0;
  for (let m = UNICODE_ESCAPE.exec(text); m !== null; m = UNICODE_ESCAPE.exec(text)) {
    const prefixLen = m.index - last;
    if (prefixLen > 0) {
      outChars += prefixLen;
      enforceOutputChars(outChars, limits, 'decodeUnicodeEscapes output');
      chunks.push(text.slice(last, m.index));
    }
    const decoded = String.fromCharCode(Number.parseInt(m[1] as string, 16));
    outChars += decoded.length;
    enforceOutputChars(outChars, limits, 'decodeUnicodeEscapes output');
    chunks.push(decoded);
    last = m.index + m[0].length;
  }
  const tailLen = text.length - last;
  if (tailLen > 0) {
    outChars += tailLen;
    enforceOutputChars(outChars, limits, 'decodeUnicodeEscapes output');
    chunks.push(text.slice(last));
  }
  return chunks.join('');
}

/**
 * Count how many well-formed `\uXXXX` escapes a string contains. Useful for
 * deciding whether decoding changed anything without comparing strings.
 */
export function countUnicodeEscapes(text: string, options?: LegacyLimitOptions): number {
  requireString(text, 'text');
  const limits = resolveLegacyLimits(options, 'countUnicodeEscapes');
  enforceTextChars(text, limits, 'countUnicodeEscapes input');
  let count = 0;
  UNICODE_ESCAPE.lastIndex = 0;
  while (UNICODE_ESCAPE.exec(text) !== null) count++;
  return count;
}

/** True when `text` contains at least one decodable `\uXXXX` escape. */
export function hasUnicodeEscapes(text: string, options?: LegacyLimitOptions): boolean {
  requireString(text, 'text');
  const limits = resolveLegacyLimits(options, 'hasUnicodeEscapes');
  enforceTextChars(text, limits, 'hasUnicodeEscapes input');
  UNICODE_ESCAPE.lastIndex = 0;
  return UNICODE_ESCAPE.test(text);
}
