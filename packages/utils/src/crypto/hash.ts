/**
 * Hashing — the package's pure-TS MD5 plus
 * `globalThis.crypto.subtle` for SHA-1/256/384/512. Byte caps are enforced
 * BEFORE hashing (invariant 4: limits before allocation), and failures are
 * typed `ToolkitError`s.
 */

import { ToolkitError } from '@leviro/toolkit-core';
import { assertOptionsObject } from '../options.js';
import { md5Bytes } from './md5.js';

export type HashAlgorithm = 'MD5' | 'SHA-1' | 'SHA-256' | 'SHA-384' | 'SHA-512';

/** Subtle's algorithm names, minus MD5 (Web Crypto never had it — by design). */
const SUBTLE_ALGOS = {
  'SHA-1': 'SHA-1',
  'SHA-256': 'SHA-256',
  'SHA-384': 'SHA-384',
  'SHA-512': 'SHA-512',
} as const satisfies Record<string, string>;

export type SubtleHashAlgorithm = keyof typeof SUBTLE_ALGOS;

/**
 * Default input budget: 10 MiB. MD5 is a pure-TS block loop (~1–2 MB/s on
 * modest hardware); the cap keeps a stray multi-hundred-MB string from
 * freezing the event loop. Raise it deliberately if you have a reason.
 */
export const DEFAULT_MAX_HASH_BYTES = 10 * 1024 * 1024;

export interface HashOptions {
  /** Maximum input size in bytes, checked before any hashing work. Default 10 MiB. */
  maxBytes?: number;
}

function enforceLimit(input: string | Uint8Array, maxBytes: number | undefined): Uint8Array {
  if (typeof input !== 'string' && !(input instanceof Uint8Array)) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `hash: input must be a string or Uint8Array, got ${input === null ? 'null' : typeof input}.`,
    );
  }
  const max = maxBytes ?? DEFAULT_MAX_HASH_BYTES;
  if (maxBytes !== undefined && (!Number.isSafeInteger(maxBytes) || maxBytes < 0)) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `maxBytes must be a non-negative safe integer, got ${String(maxBytes)}.`,
    );
  }
  if (typeof input === 'string' && input.length > max) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `Input of at least ${String(input.length)} bytes exceeds the ${String(max)}-byte hashing budget.`,
      { details: { bytes: input.length, max } },
    );
  }
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  if (bytes.byteLength > max) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `Input of ${String(bytes.byteLength)} bytes exceeds the ${String(max)}-byte hashing budget.`,
      { details: { bytes: bytes.byteLength, max } },
    );
  }
  return bytes;
}

/** MD5 of text or bytes → 32-char lowercase hex. Pure TS, synchronous. */
export function md5Hex(input: string | Uint8Array, options: HashOptions = {}): string {
  assertOptionsObject(options, 'md5Hex');
  return md5Bytes(enforceLimit(input, options.maxBytes));
}

/** SHA-1/256/384/512 via Web Crypto → lowercase hex. */
export async function shaHex(
  algorithm: SubtleHashAlgorithm,
  input: string | Uint8Array,
  options: HashOptions = {},
): Promise<string> {
  assertOptionsObject(options, 'shaHex');
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new ToolkitError(
      'RUNTIME_UNSUPPORTED',
      'globalThis.crypto.subtle is unavailable; SHA hashing needs Web Crypto.',
    );
  }
  // hasOwnProperty, not a bare lookup: `SUBTLE_ALGOS['constructor']` and
  // friends resolve to Object.prototype members, which would sail past the
  // `!name` guard and reach subtle.digest as a function.
  const name = Object.hasOwn(SUBTLE_ALGOS, algorithm) ? SUBTLE_ALGOS[algorithm] : undefined;
  if (!name) {
    throw new ToolkitError('INVALID_INPUT', `shaHex: unknown SHA algorithm ${String(algorithm)}.`);
  }
  const bytes = enforceLimit(input, options.maxBytes);
  // Copy through a real ArrayBuffer: TS 5.7+ types Uint8Array generically
  // over the buffer kind, and `Uint8Array<ArrayBufferLike>` is not a
  // `BufferSource` even though it always is at runtime here.
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  const digest = await subtle.digest(name, copy.buffer as ArrayBuffer);
  let hex = '';
  for (const b of new Uint8Array(digest)) hex += b.toString(16).padStart(2, '0');
  return hex;
}

/**
 * One entry point for every supported algorithm.
 * MD5 runs through the pure-TS implementation; the SHA family through
 * `crypto.subtle`.
 */
export async function hashText(
  input: string | Uint8Array,
  algorithm: HashAlgorithm,
  options: HashOptions = {},
): Promise<string> {
  assertOptionsObject(options, 'hashText');
  if (algorithm === 'MD5') return md5Hex(input, options);
  return shaHex(algorithm, input, options);
}

/** Hash the same input with every supported algorithm, in a fixed order. */
export async function hashAll(
  input: string | Uint8Array,
  options: HashOptions = {},
): Promise<Record<HashAlgorithm, string>> {
  assertOptionsObject(options, 'hashAll');
  const algos: HashAlgorithm[] = ['MD5', 'SHA-1', 'SHA-256', 'SHA-384', 'SHA-512'];
  const out = {} as Record<HashAlgorithm, string>;
  for (const a of algos) out[a] = await hashText(input, a, options);
  return out;
}
