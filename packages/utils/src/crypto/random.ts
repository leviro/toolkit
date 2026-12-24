/**
 * CSPRNG primitives shared by every generator in /crypto.
 *
 * `randomIndex` is the load-bearing function: it is EXACT unbiased rejection
 * sampling over a 32-bit draw. The naive `% size` alternative is a security
 * bug — the first `2^32 % size` values of the range come up one count more
 * often than the rest — and every entropy number this package reports is only
 * true because of the rejection loop below. Pinned by a distribution test in
 * `test/randomness.spec.ts`.
 */

import { ToolkitError } from '@leviro/toolkit-core';

/** globalThis.crypto with a typed error when the host has none. */
export function getCrypto(): Crypto {
  const c = globalThis.crypto;
  if (!c || typeof c.getRandomValues !== 'function') {
    throw new ToolkitError(
      'RUNTIME_UNSUPPORTED',
      'globalThis.crypto.getRandomValues is unavailable in this runtime.',
    );
  }
  return c;
}

/**
 * Unbiased uniform integer in [0, size) via rejection sampling.
 *
 * password generator: draw a 32-bit word,
 * reject everything at or above the largest multiple of `size` that fits in
 * 2^32, and only then reduce with `%`. Kept exact — do not "simplify" to
 * `Math.floor(Math.random() * size)` or an unguarded modulo.
 */
export function randomIndex(size: number): number {
  if (!Number.isInteger(size) || size <= 0 || size > 2 ** 32) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `randomIndex size must be a positive integer, got ${String(size)}.`,
    );
  }
  const limit = Math.floor(2 ** 32 / size) * size;
  const scratch = new Uint32Array(1);
  const crypto = getCrypto();
  let word: number;
  do {
    crypto.getRandomValues(scratch);
    word = scratch[0] ?? 0;
  } while (word >= limit);
  return word % size;
}

/**
 * Cryptographically-random integer in [min, max] inclusive — the unbiased
 * secureInt, with typed validation instead of
 * NaN propagation.
 */
export function secureInt(min: number, max: number): number {
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max)) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `randomInt bounds must be safe integers, got [${String(min)}, ${String(max)}].`,
    );
  }
  if (min > max) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `randomInt: min (${String(min)}) must be <= max (${String(max)}).`,
    );
  }
  const range = max - min + 1;
  // Range wider than 2^32: rejection over a single 32-bit word cannot cover
  // it. Compose two words — rejection sampling per word, so still exact.
  if (range > 2 ** 32) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `randomInt range too wide (${String(range)}); max span is 2^32.`,
    );
  }
  // Rejection bound is 2^32 (the word space size), NOT 0xffffffff: with the
  // latter, range === 2^32 computes floor(0xffffffff / 2^32) === 0 and the
  // loop below never terminates. randomIndex uses the same bound.
  const maxValid = Math.floor(2 ** 32 / range) * range;
  const buf = new Uint32Array(1);
  const crypto = getCrypto();
  let v: number;
  do {
    crypto.getRandomValues(buf);
    v = buf[0] ?? 0;
  } while (v >= maxValid);
  return min + (v % range);
}

/** Web Crypto limits getRandomValues to 65,536 bytes per call. */
const GET_RANDOM_VALUES_MAX_BYTES = 65_536;

/** Uniform random bytes from the platform CSPRNG. */
export function randomBytes(length: number): Uint8Array {
  if (!Number.isInteger(length) || length < 0 || length > 2 ** 24) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `randomBytes length must be an integer in [0, ${String(2 ** 24)}], got ${String(length)}.`,
    );
  }
  const out = new Uint8Array(length);
  const crypto = getCrypto();
  for (let offset = 0; offset < length; offset += GET_RANDOM_VALUES_MAX_BYTES) {
    const end = Math.min(offset + GET_RANDOM_VALUES_MAX_BYTES, length);
    crypto.getRandomValues(out.subarray(offset, end));
  }
  return out;
}
