/**
 * Unicode escape decoding.
 *
 * Turns `\uXXXX` escape sequences — the form JSON and API payloads use when
 * they cannot carry raw non-ASCII — into the characters they denote. Arabic
 * is the primary use case (JSON routinely ships Arabic as
 * `\u0627\u0633...`), but the function is script-agnostic.
 */
import { enforceCharLimit } from './markdown-whatsapp.js';

const UNICODE_ESCAPE = /\\u([0-9a-fA-F]{4})/g;

/**
 * Replace `\uXXXX` escape sequences with the characters they denote.
 *
 *     decodeUnicodeEscapes('"\\u0627\\u0633\\u0627\\u0645\\u0629"')
 *     // => '"أسامة"'
 *
 * Semantics, all inherited from the source converter:
 *
 * - Only the four-hex-digit form is decoded. `\u{627}`, `\x41`, and malformed
 *   escapes like `\u06` or `\uZZZZ` are left exactly as written.
 * - Adjacent surrogate escapes (`\ud83d\ude00`) combine into the astral
 *   character, because each `String.fromCharCode` result is concatenated.
 * - Lone surrogates (`\ud83d` with no partner) stay lone; JS strings hold
 *   them without complaint, same as the source.
 * - Escapes inside what looks like code are decoded too — this function does
 *   not parse, it only unescapes.
 *
 * The scan is a single linear pass; the regex has no nested quantifiers and
 * cannot backtrack quadratically.
 */
export function decodeUnicodeEscapes(text: string, options?: { maxChars?: number }): string {
  enforceCharLimit(text, options?.maxChars);
  if (!text.includes('\\u')) return text;
  return text.replace(UNICODE_ESCAPE, (_m: string, hex: string): string =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
}

/**
 * Count how many well-formed `\uXXXX` escapes a string contains. Useful for
 * deciding whether decoding changed anything without comparing strings.
 */
export function countUnicodeEscapes(text: string, options?: { maxChars?: number }): number {
  enforceCharLimit(text, options?.maxChars);
  let count = 0;
  UNICODE_ESCAPE.lastIndex = 0;
  while (UNICODE_ESCAPE.exec(text) !== null) count++;
  return count;
}

/** True when `text` contains at least one decodable `\uXXXX` escape. */
export function hasUnicodeEscapes(text: string): boolean {
  UNICODE_ESCAPE.lastIndex = 0;
  return UNICODE_ESCAPE.test(text);
}
