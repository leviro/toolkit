/**
 * Secret generator — unifies Toolbay's two overlapping tools per inventory
 * items #18 (`apps/api/src/modules/secret-key/secret-key.service.ts`) and #82
 * (`apps/web/src/components/tools/SecretGenerator.tsx`): random bytes drawn
 * from the platform CSPRNG, encoded as hex / base64 / base64url, with the
 * honest entropy report (the encoded characters can never carry more entropy
 * than the source bytes, and `encodedEntropyBits` takes the minimum).
 *
 * Toolkit changes over the sources: silent clamping (`Math.min(256,
 * Math.max(8, …))`) became a typed `INVALID_INPUT`; the SecretGenerator's
 * character-count-truncation mode is gone — you choose BYTES, the encoding
 * length follows, and the report is always about the real draw.
 */

import { ToolkitError } from '@leviro/toolkit-core';
import { type EntropyBand, encodedEntropyBits, entropyBand } from './entropy.js';
import { randomBytes } from './random.js';

export type SecretEncoding = 'hex' | 'base64' | 'base64url';

export interface GenerateSecretOptions {
  /** Number of random bytes to draw. Integer in [1, 1024]. Default 32. */
  bytes?: number;
  /** Output encoding. Default 'hex' (Toolbay's `crypto` method). */
  encoding?: SecretEncoding;
}

export interface GeneratedSecret {
  value: string;
  /** Random bytes actually drawn. */
  bytes: number;
  encoding: SecretEncoding;
  /** Character length of `value`. */
  length: number;
  /** min(bytes*8, chars * log2(alphabet)) — the smaller of the two limits. */
  entropyBits: number;
  entropyBand: EntropyBand;
}

export const MAX_SECRET_BYTES = 1024;

/** bytes → hex (lowercase), same shape as `randomBytes(n).toString('hex')`. */
export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

/**
 * bytes → base64. Chunked so a large buffer never blows the argument limit
 * of `String.fromCharCode`, and padded to 4-char groups by `btoa` itself.
 */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    let s = '';
    const end = Math.min(i + CHUNK, bytes.length);
    for (let j = i; j < end; j++) s += String.fromCharCode(bytes[j] ?? 0);
    out += btoa(s);
  }
  return out;
}

export function generateSecret(options: GenerateSecretOptions = {}): GeneratedSecret {
  const { bytes = 32, encoding = 'hex' } = options;

  if (!Number.isInteger(bytes) || bytes < 1 || bytes > MAX_SECRET_BYTES) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `generateSecret: bytes must be an integer in [1, ${String(MAX_SECRET_BYTES)}], got ${String(bytes)}.`,
    );
  }
  if (encoding !== 'hex' && encoding !== 'base64' && encoding !== 'base64url') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `generateSecret: unknown encoding ${String(encoding)}.`,
    );
  }

  const raw = randomBytes(bytes);
  let value: string;
  if (encoding === 'hex') {
    value = bytesToHex(raw);
  } else if (encoding === 'base64') {
    value = bytesToBase64(raw);
  } else {
    value = bytesToBase64(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  const alphabetSize = encoding === 'hex' ? 16 : 64;
  const entropyBits = encodedEntropyBits(value.length, alphabetSize, bytes);
  return {
    value,
    bytes,
    encoding,
    length: value.length,
    entropyBits,
    entropyBand: entropyBand(entropyBits),
  };
}
