/**
 * Entropy for generated secrets (NIST SP 800-57 entropy math & bands).
 *
 * The qualifier is the whole design. A bits-of-entropy number is
 * only meaningful for a value drawn *uniformly* from a *known* alphabet by a
 * machine — which is exactly what these generators do and exactly what a
 * human-chosen password is not. So nothing here takes a string. Every
 * function takes the *parameters of the draw*, because that is the only thing
 * entropy is a property of.
 *
 * Two honesty constraints, kept from the source:
 *
 * - No "time to crack" figure anywhere. It requires inventing an attacker's
 *   hardware, their budget, and the victim's hashing algorithm. Bits and a
 *   band are defensible; "3 million years" is a guess wearing a lab coat.
 * - No band is called "unbreakable". The top band is `excellent`.
 */

import { ToolkitError } from '@leviro/toolkit-core';

/**
 * Entropy of a UUID v4 — **122 bits, not 128.**
 *
 * `crypto.randomUUID()` returns 128 random-looking bits, but 6 of them are not
 * random: 4 encode the version and 2 the variant, both fixed by RFC 9562. A
 * page that reports 128 is overstating its own output by a factor of 64, and
 * it is the single most common way this number is quoted wrongly.
 */
export const UUID_V4_ENTROPY_BITS = 122;

/**
 * Bits of entropy in `picks` independent uniform draws from an alphabet.
 *
 * This is only the true entropy if the draw really is uniform. A generator that
 * reduces a random integer with `% alphabetSize` is *not* uniform — the first
 * `2^32 % alphabetSize` values are one count more likely than the rest — so a
 * generator quoting this number owes its users rejection sampling. See
 * `randomIndex` in `random.ts`.
 */
export function uniformPickEntropyBits(picks: number, alphabetSize: number): number {
  if (!Number.isFinite(picks) || !Number.isFinite(alphabetSize)) {
    throw new ToolkitError(
      'INVALID_INPUT',
      'uniformPickEntropyBits: picks and alphabetSize must be finite numbers.',
    );
  }
  if (picks <= 0 || alphabetSize <= 1) return 0;
  return picks * Math.log2(alphabetSize);
}

/**
 * Entropy of an encoded random string, which is the smaller of two limits.
 *
 * A 64-character hex string does not carry 64 characters' worth of entropy if
 * it was encoded from 8 random bytes — it carries 64 bits and a lot of
 * repetition. Equally, 32 random bytes truncated to 8 hex characters carry 32
 * bits, not 256. Taking the minimum is what keeps the answer true when the
 * generator's byte maths and its output length disagree.
 */
export function encodedEntropyBits(
  characters: number,
  alphabetSize: number,
  sourceBytes: number,
): number {
  if (typeof sourceBytes !== 'number' || !Number.isFinite(sourceBytes) || sourceBytes < 0) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `encodedEntropyBits: sourceBytes must be a non-negative finite number, got ${String(sourceBytes)}.`,
    );
  }
  return Math.min(sourceBytes * 8, uniformPickEntropyBits(characters, alphabetSize));
}

export type EntropyBand = 'weak' | 'fair' | 'strong' | 'excellent';

/**
 * Band thresholds, in bits.
 *
 * Anchored on NIST SP 800-57's security-strength guidance rather than picked to
 * make the default settings look good: 112 bits is the minimum strength it
 * considers acceptable for protecting data beyond 2030, so that is where
 * `excellent` starts. 80 bits was the previous such floor and is now
 * deprecated for new work, which makes it the honest boundary for `strong`.
 * Below 60 bits an offline attacker with commodity hardware is the expected
 * outcome, not the worst case.
 */
export const ENTROPY_BANDS: ReadonlyArray<{ band: EntropyBand; minBits: number }> = [
  { band: 'excellent', minBits: 112 },
  { band: 'strong', minBits: 80 },
  { band: 'fair', minBits: 60 },
  { band: 'weak', minBits: 0 },
];

export function entropyBand(bits: number): EntropyBand {
  for (const { band, minBits } of ENTROPY_BANDS) {
    if (bits >= minBits) return band;
  }
  return 'weak';
}

/**
 * How to show a bit count.
 *
 * Rounded down, never up: reporting 71.9 bits as 72 overstates the value, and
 * this is the one direction a security number must not err in.
 */
export function formatEntropyBits(bits: number): number {
  return Math.floor(bits);
}
