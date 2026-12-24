/**
 * Shared numeric validation for every calculator. One rule, typed:
 * a calculator input must be a FINITE number (or a finite numeric string
 * the caller pasted from a spreadsheet), inside an explicit inclusive
 * range. Everything else is `INVALID_INPUT` — never NaN propagation, never
 * a silent clamp.
 */
import { ToolkitError } from '@leviro/toolkit-core';

/** Accept numbers and numeric strings; reject everything else, typed. */
export function finiteNumber(value: unknown, name: string): number {
  let n: number;
  if (typeof value === 'number') {
    n = value;
  } else if (typeof value === 'string' && value.trim() !== '') {
    n = Number(value);
  } else {
    throw new ToolkitError('INVALID_INPUT', `${name}: expected a number, got ${describe(value)}.`);
  }
  if (!Number.isFinite(n)) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `${name}: expected a finite number, got ${String(value)}.`,
    );
  }
  return n;
}

/** finiteNumber + inclusive range check. */
export function inRange(value: unknown, name: string, min: number, max: number): number {
  const n = finiteNumber(value, name);
  if (n < min || n > max) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `${name}: ${String(n)} is outside the allowed range [${String(min)}, ${String(max)}].`,
      { details: { [name]: n, min, max } },
    );
  }
  return n;
}

function describe(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  return typeof value;
}

/** Round to `digits` decimal places without float-display artefacts or `-0`. */
export function roundTo(value: number, digits: number): number {
  if (!Number.isFinite(value) || digits < 0) return value;
  if (value === 0) return 0;
  const sign = value < 0 ? -1 : 1;
  const abs = Math.abs(value);
  // Every IEEE-754 double >= 2^52 is already an exact integer with no fractional part.
  if (abs >= 4_503_599_627_370_496) return value;
  const [mantissa, expStr] = abs.toString().split('e');
  const exp = expStr !== undefined ? Number(expStr) : 0;
  const shifted = Number(`${mantissa}e${String(exp + digits)}`);
  if (!Number.isFinite(shifted)) return value;
  const rounded = Math.round(shifted);
  const [rMantissa, rExpStr] = rounded.toString().split('e');
  const rExp = rExpStr !== undefined ? Number(rExpStr) : 0;
  const out = Number(`${rMantissa}e${String(rExp - digits)}`) * sign;
  return out === 0 ? 0 : out;
}
