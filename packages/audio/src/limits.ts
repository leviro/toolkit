/**
 * Input validation for the argument builders.
 *
 * Every value that reaches a generated FFmpeg argument passes through one of
 * these checks FIRST. The builders never interpolate a caller string into an
 * argument: formats are whitelist keys, codecs come from an internal map, and
 * numbers are re-serialized from validated `number` values — so a hostile
 * option cannot produce an argument token that is not in the allowed shape.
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

export function assertBitrateKbps(value: unknown, label = 'bitrateKbps'): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 8 || value > 1536) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `${label} must be a finite number in [8, 1536] kbps, got ${String(value)}.`,
      { details: { label, value: String(value) } },
    );
  }
  return value;
}

export function assertSampleRateHz(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 4000 || value > 384000) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `sampleRateHz must be an integer in [4000, 384000], got ${String(value)}.`,
      { details: { value: String(value) } },
    );
  }
  return value;
}

export function assertChannels(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 16) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `channels must be an integer in [1, 16], got ${String(value)}.`,
      { details: { value: String(value) } },
    );
  }
  return value;
}

/**
 * Serialize a validated number for an FFmpeg argument. Only reachable with
 * values that passed the checks above, so the result is always a plain
 * non-negative decimal — never a string with separators the FFmpeg argument
 * parser would treat as filter/option syntax.
 */
export function num(value: number): string {
  if (!Number.isFinite(value) || value < 0) {
    // Unreachable by construction; fails closed rather than emit anything.
    throw new ToolkitError('PROCESSING_FAILED', `Internal: cannot serialize ${String(value)}.`);
  }
  return String(value);
}
