/**
 * Input validation for the video builders — the same discipline as
 * `@leviro/toolkit-audio`'s `limits.ts`, re-declared so both packages stay
 * core-only (structural typing keeps them interoperable).
 */
import { ToolkitError } from '@leviro/toolkit-core';

/** Upper bound on any single time position/duration (24 h). */
export const MAX_SECONDS = 24 * 60 * 60;

export function assertSeconds(value: unknown, label: string, max = MAX_SECONDS): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `${label} must be a finite number of seconds in [0, ${max}], got ${String(value)}.`,
      { details: { label, value: String(value) } },
    );
  }
  return value;
}

/**
 * Serialize a validated number for an FFmpeg argument. Only reachable with
 * values that passed the checks above, so the result is always a plain
 * non-negative decimal.
 */
export function num(value: number): string {
  if (!Number.isFinite(value) || value < 0) {
    // Unreachable by construction; fails closed rather than emit anything.
    throw new ToolkitError('PROCESSING_FAILED', `Internal: cannot serialize ${String(value)}.`);
  }
  return String(value);
}
