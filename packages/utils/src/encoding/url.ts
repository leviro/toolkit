/**
 * URL encoding helpers (encodeURI vs
 * encodeURIComponent modes). Failures are typed `MALFORMED_INPUT`, and
 * query helpers are included.
 */

import { ToolkitError } from '@leviro/toolkit-core';
import { assertOptionsObject } from '../options.js';

export interface UrlEncodeOptions {
  /**
   * Encode everything except URL-reserved characters (encodeURI semantics).
   * Default false → encodeURIComponent semantics (safe inside a query value).
   */
  wholeUrl?: boolean;
}

/** Percent-encode. `wholeUrl: true` mirrors encodeURI; otherwise encodeURIComponent. */
export function urlEncode(input: string, options: UrlEncodeOptions = {}): string {
  assertOptionsObject(options, 'urlEncode');
  if (typeof input !== 'string') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `urlEncode: expected a string, got ${input === null ? 'null' : typeof input}.`,
    );
  }
  try {
    return options.wholeUrl === true ? encodeURI(input) : encodeURIComponent(input);
  } catch (cause) {
    throw new ToolkitError('MALFORMED_INPUT', 'urlEncode: input cannot be percent-encoded.', {
      cause,
    });
  }
}

/**
 * Percent-decode. Malformed `%` sequences (`%zz`, a trailing `%`, a truncated
 * `%2`) throw URIError natively — here they become typed `MALFORMED_INPUT`.
 */
export function urlDecode(input: string, options: UrlEncodeOptions = {}): string {
  assertOptionsObject(options, 'urlDecode');
  if (typeof input !== 'string') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `urlDecode: expected a string, got ${input === null ? 'null' : typeof input}.`,
    );
  }
  try {
    return options.wholeUrl === true ? decodeURI(input) : decodeURIComponent(input);
  } catch (cause) {
    throw new ToolkitError('MALFORMED_INPUT', 'urlDecode: malformed percent-encoded input.', {
      cause,
    });
  }
}

/**
 * Serialize a record as an `application/x-www-form-urlencoded` query string
 * (no leading `?`). Values are percent-encoded per URLSearchParams rules.
 */
export function encodeQueryParams(params: Record<string, string | number | boolean>): string {
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    throw new ToolkitError('INVALID_INPUT', 'encodeQueryParams: expected a params object.');
  }
  const sp = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) sp.append(key, String(value));
  return sp.toString();
}

/**
 * Parse a query string (with or without the leading `?`) into every value of
 * every key. A malformed `%` escape anywhere in the raw query (`%zz`, a lone
 * trailing `%`) is typed `MALFORMED_INPUT` — checked BEFORE parsing, because
 * `URLSearchParams` silently keeps bad escapes as literal text and the tool's
 * contract is that they are errors, not data.
 */
export function decodeQueryParams(query: string): Record<string, string[]> {
  if (typeof query !== 'string') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `decodeQueryParams: expected a string, got ${query === null ? 'null' : typeof query}.`,
    );
  }
  const raw = query.startsWith('?') ? query.slice(1) : query;
  try {
    decodeURIComponent(raw);
  } catch (cause) {
    throw new ToolkitError(
      'MALFORMED_INPUT',
      'decodeQueryParams: malformed percent-escape or invalid UTF-8 in query string.',
      { cause },
    );
  }
  const sp = new URLSearchParams(raw);
  // Null-prototype accumulator: with a plain object, `out['__proto__']`
  // reads Object.prototype (truthy, not an array) and the `??= []` below
  // crashes with a raw TypeError — an untyped crash on a crafted query key.
  const out: Record<string, string[]> = Object.create(null);
  for (const [key, value] of sp.entries()) {
    const bucket = out[key];
    if (bucket === undefined) out[key] = [value];
    else bucket.push(value);
  }
  return out;
}
