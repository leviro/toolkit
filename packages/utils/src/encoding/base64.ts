/**
 * Base64 encode/decode — ported from Toolbay `Base64.tsx` (its convert
 * function is the classic `btoa(unescape(encodeURIComponent(text)))` pair).
 * Toolkit replaces the deprecated `unescape`/`escape` shim with explicit
 * `TextEncoder`/`TextDecoder`, makes decoding STRICT (invalid characters,
 * invalid padding, and invalid UTF-8 output are typed `MALFORMED_INPUT`,
 * not silently tolerated), and adds a url-safe variant and byte input.
 */

import { ToolkitError } from '@leviro/toolkit-core';

/** Input budget: base64 of 32 MiB is ~43 MB of string; cap it before that. */
export const DEFAULT_MAX_BASE64_INPUT_BYTES = 32 * 1024 * 1024;

export interface Base64Options {
  /** Emit/accept the URL-safe alphabet (`-`/`_`, padding optional). Default false. */
  urlSafe?: boolean;
  /** Maximum input bytes (encode) or decoded bytes (decode). */
  maxBytes?: number;
}

const STANDARD_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
// Padding optional for the url-safe alphabet, tails included: real JWTs are
// unpadded base64url, so a segment whose length%4 is 2 or 3 with no `=` (the
// 2-char remainder is roughly half of all payloads) must decode. The
// normalize step below re-pads before atob regardless.
const URL_SAFE_RE = /^(?:[A-Za-z0-9_-]{4})*(?:[A-Za-z0-9_-]{2}(?:==)?|[A-Za-z0-9_-]{3}=?)?$/;

/**
 * UTF-8-safe base64 encode of text or bytes.
 * `urlSafe: true` swaps `+/` for `-_` and strips `=` padding.
 */
export function base64Encode(input: string | Uint8Array, options: Base64Options = {}): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const max = options.maxBytes ?? DEFAULT_MAX_BASE64_INPUT_BYTES;
  if (bytes.byteLength > max) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `base64Encode: ${String(bytes.byteLength)} bytes exceeds the ${String(max)}-byte budget.`,
      { details: { bytes: bytes.byteLength, max } },
    );
  }
  let out = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    let s = '';
    const end = Math.min(i + CHUNK, bytes.length);
    for (let j = i; j < end; j++) s += String.fromCharCode(bytes[j] as number);
    out += btoa(s);
  }
  if (options.urlSafe) {
    out = out.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  return out;
}

/**
 * Strict base64 decode → bytes.
 *
 * `btoa`/`atob` alone are too loose for untrusted input: `atob` skips ASCII
 * whitespace, tolerates missing padding, and hands back latin1 chars that a
 * naive `TextDecoder` would mangle. Validation here is the full alphabet +
 * padding rules, and the UTF-8 decode is `fatal: true`, so a token carrying
 * invalid UTF-8 fails as `MALFORMED_INPUT` instead of U+FFFD soup.
 */
export function base64DecodeBytes(input: string, options: Base64Options = {}): Uint8Array {
  const text = input.trim();
  const re = options.urlSafe ? URL_SAFE_RE : STANDARD_RE;
  if (!re.test(text)) {
    throw new ToolkitError('MALFORMED_INPUT', 'base64Decode: input is not valid base64.', {
      details: { urlSafe: options.urlSafe === true },
    });
  }
  const normalized = options.urlSafe ? text.replace(/-/g, '+').replace(/_/g, '/') : text;
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  let binary: string;
  try {
    binary = atob(padded);
  } catch (cause) {
    throw new ToolkitError('MALFORMED_INPUT', 'base64Decode: input is not valid base64.', {
      cause,
    });
  }
  const max = options.maxBytes ?? DEFAULT_MAX_BASE64_INPUT_BYTES;
  if (binary.length > max) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `base64Decode: decoded ${String(binary.length)} bytes exceeds the ${String(max)}-byte budget.`,
      { details: { bytes: binary.length, max } },
    );
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * Strict base64 decode → UTF-8 text. Invalid UTF-8 in the payload is a typed
 * `MALFORMED_INPUT`, never replacement characters.
 */
export function base64Decode(input: string, options: Base64Options = {}): string {
  const bytes = base64DecodeBytes(input, options);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (cause) {
    throw new ToolkitError('MALFORMED_INPUT', 'base64Decode: decoded bytes are not valid UTF-8.', {
      cause,
    });
  }
}
