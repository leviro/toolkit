/**
 * Text ↔ binary/hex/decimal byte strings. Same per-byte encodings and the same whitespace-separated
 * format; Toolkit makes invalid groups and out-of-range bytes typed
 * `MALFORMED_INPUT` instead of a boolean flag, and decodes UTF-8 strictly.
 */

import { ToolkitError } from '@leviro/toolkit-core';

export type ByteFormat = 'binary' | 'hex' | 'decimal';

const RADIX: Record<ByteFormat, number> = { binary: 2, hex: 16, decimal: 10 };
const VALID: Record<ByteFormat, RegExp> = {
  binary: /^[01]+$/,
  hex: /^[0-9a-fA-F]+$/,
  decimal: /^[0-9]+$/,
};

/** Input budget for byte-string round trips. */
export const DEFAULT_MAX_BYTE_FORMAT_CHARS = 1_000_000;

/**
 * UTF-8 text → whitespace-separated byte representation.
 * binary: 8-bit groups; hex: 2-digit groups; decimal: 0–255 values.
 */
export function textToBytesFormat(
  text: string,
  base: ByteFormat,
  maxChars: number = DEFAULT_MAX_BYTE_FORMAT_CHARS,
): string {
  if (typeof text !== 'string') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `textToBytesFormat: expected a string, got ${text === null ? 'null' : typeof text}.`,
    );
  }
  if (!Object.hasOwn(RADIX, base)) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `textToBytesFormat: unknown byte format ${String(base)}.`,
    );
  }
  if (!Number.isSafeInteger(maxChars) || maxChars < 0) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `textToBytesFormat: maxChars must be a non-negative safe integer, got ${String(maxChars)}.`,
    );
  }
  if (text.length > maxChars) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `textToBytesFormat: input longer than ${String(maxChars)} characters.`,
      {
        details: { length: text.length, maxChars },
      },
    );
  }
  const bytes = new TextEncoder().encode(text);
  return Array.from(bytes)
    .map((b) =>
      base === 'binary'
        ? b.toString(2).padStart(8, '0')
        : base === 'hex'
          ? b.toString(16).padStart(2, '0')
          : String(b),
    )
    .join(' ');
}

/**
 * Whitespace-separated byte representation → UTF-8 text.
 * Invalid characters for the base, or values outside 0–255, are typed
 * `MALFORMED_INPUT`; so are byte sequences that are not valid UTF-8.
 */
export function bytesFormatToText(
  code: string,
  base: ByteFormat,
  maxChars: number = DEFAULT_MAX_BYTE_FORMAT_CHARS,
): string {
  if (typeof code !== 'string') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `bytesFormatToText: expected a string, got ${code === null ? 'null' : typeof code}.`,
    );
  }
  if (!Object.hasOwn(RADIX, base)) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `bytesFormatToText: unknown byte format ${String(base)}.`,
    );
  }
  if (!Number.isSafeInteger(maxChars) || maxChars < 0) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `bytesFormatToText: maxChars must be a non-negative safe integer, got ${String(maxChars)}.`,
    );
  }
  if (code.length > maxChars) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `bytesFormatToText: input longer than ${String(maxChars)} characters.`,
    );
  }
  const parts = code.trim().split(/\s+/).filter(Boolean);
  const bytes: number[] = [];
  for (const p of parts) {
    if (!VALID[base].test(p)) {
      throw new ToolkitError(
        'MALFORMED_INPUT',
        `bytesFormatToText: "${p}" is not a valid ${base} byte.`,
        {
          details: { group: p, base },
        },
      );
    }
    const n = parseInt(p, RADIX[base]);
    if (Number.isNaN(n) || n < 0 || n > 255) {
      throw new ToolkitError(
        'MALFORMED_INPUT',
        `bytesFormatToText: "${p}" is outside 0–255 for ${base}.`,
        {
          details: { group: p, base },
        },
      );
    }
    bytes.push(n);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes));
  } catch (cause) {
    throw new ToolkitError(
      'MALFORMED_INPUT',
      'bytesFormatToText: byte sequence is not valid UTF-8.',
      {
        cause,
      },
    );
  }
}
