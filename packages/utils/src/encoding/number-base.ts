/**
 * Number base conversion — BigInt
 * based, so arbitrarily large integers convert exactly. Toolkit generalises
 * the UI's fixed 2/8/10/16 bases to any radix in [2, 36], validates digits
 * per radix, strips `0b`/`0o`/`0x` prefixes like the original, and adds a
 * digit-count cap: BigInt conversion of a million-digit string is quadratic
 * work, and the tool must not let an untrusted page do that to the caller's
 * event loop.
 */

import { ToolkitError } from '@leviro/toolkit-core';
import { assertOptionsObject } from '../options.js';

/** Digits available per radix, 2 through 36. */
const DIGITS = '0123456789abcdefghijklmnopqrstuvwxyz';

/** Input digit cap (CPU guard). Output is bounded by input*log2(in)/log2(out). */
export const DEFAULT_MAX_DIGITS = 4096;

export interface ConvertNumberBaseOptions {
  /** Maximum input digit count (after prefix strip). Default 4096. */
  maxDigits?: number;
  /** Uppercase output digits. Default true. */
  uppercase?: boolean;
}

export function convertNumberBase(
  value: string,
  fromRadix: number,
  toRadix: number,
  options: ConvertNumberBaseOptions = {},
): string {
  assertOptionsObject(options, 'convertNumberBase');
  if (typeof value !== 'string') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `convertNumberBase: expected a string, got ${value === null ? 'null' : typeof value}.`,
    );
  }
  if (!Number.isInteger(fromRadix) || fromRadix < 2 || fromRadix > 36) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `convertNumberBase: fromRadix must be an integer in [2, 36], got ${String(fromRadix)}.`,
    );
  }
  if (!Number.isInteger(toRadix) || toRadix < 2 || toRadix > 36) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `convertNumberBase: toRadix must be an integer in [2, 36], got ${String(toRadix)}.`,
    );
  }
  const maxDigits = options.maxDigits ?? DEFAULT_MAX_DIGITS;
  if (!Number.isSafeInteger(maxDigits) || maxDigits < 1) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `convertNumberBase: maxDigits must be a positive safe integer, got ${String(maxDigits)}.`,
    );
  }

  let clean = value.trim();
  if (fromRadix === 2) clean = clean.replace(/^0b/i, '');
  else if (fromRadix === 8) clean = clean.replace(/^0o/i, '');
  else if (fromRadix === 16) clean = clean.replace(/^0x/i, '');
  if (clean === '') {
    throw new ToolkitError('MALFORMED_INPUT', 'convertNumberBase: empty input.');
  }
  if (clean.length > maxDigits) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `convertNumberBase: ${String(clean.length)} digits exceeds the maxDigits budget of ${String(maxDigits)}.`,
      { details: { digits: clean.length, maxDigits } },
    );
  }

  const digitRe = new RegExp(`^[${DIGITS.slice(0, fromRadix)}]+$`, 'i');
  if (!digitRe.test(clean)) {
    throw new ToolkitError(
      'MALFORMED_INPUT',
      `convertNumberBase: "${clean}" contains digits invalid for base ${String(fromRadix)}.`,
    );
  }

  // parseWithRadix yields an exact decimal string via BigInt; re-render in
  // the target radix (BigInt has no general-radix parser of its own).
  const out = BigInt(parseWithRadix(clean, fromRadix)).toString(toRadix);
  return options.uppercase === false ? out : out.toUpperCase();
}

/** BigInt constructor accepts 0b/0o/0x prefixes only; general radix needs a loop. */
function parseWithRadix(clean: string, radix: number): string {
  // Reuse BigInt's own parser via a prefix where possible, else fold digits.
  if (radix === 2 || radix === 8 || radix === 16) {
    const prefix = radix === 2 ? '0b' : radix === 8 ? '0o' : '0x';
    return BigInt(`${prefix}${clean.toLowerCase()}`).toString(10);
  }
  let value = 0n;
  const base = BigInt(radix);
  for (const ch of clean.toLowerCase()) {
    const d = DIGITS.indexOf(ch);
    if (d < 0 || d >= radix) {
      throw new ToolkitError(
        'MALFORMED_INPUT',
        `convertNumberBase: invalid digit "${ch}" for base ${String(radix)}.`,
      );
    }
    value = value * base + BigInt(d);
  }
  return value.toString(10);
}
