/**
 * Timestamp ↔ date conversion: digits-only unix-string rule, s/ms units,
 * UTC/ISO/local outputs. Out-of-range values are typed
 * `INVALID_INPUT` (Date's silent Invalid Date is not an API surface), and
 * "relative to now" text is out (locale strings are the UI's job) — the
 * numeric breakdown is here instead.
 */

import { ToolkitError } from '@leviro/toolkit-core';
import { assertOptionsObject } from '../options.js';

export type TimestampUnit = 's' | 'ms';

/** Anything Date can represent, plus one millisecond of margin. */
const MAX_ABS_MS = 8.64e15;

export interface TimestampParts {
  ms: number;
  s: number;
  iso: string;
  utc: string;
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

export interface FromTimestampOptions {
  /** Whether `value` is in seconds (default) or milliseconds. */
  unit?: TimestampUnit;
}

function toValidDate(ms: number): Date {
  if (!Number.isFinite(ms) || Math.abs(ms) > MAX_ABS_MS) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `timestampConvert: ${String(ms)} ms is outside the representable Date range (±8.64e15).`,
    );
  }
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `timestampConvert: ${String(ms)} ms is not a valid date.`,
    );
  }
  return d;
}

/** Unix timestamp (string of digits or number, seconds by default) → date parts. */
export function fromTimestamp(
  value: string | number,
  options: FromTimestampOptions = {},
): TimestampParts {
  assertOptionsObject(options, 'fromTimestamp');
  const unit = options.unit ?? 's';
  if (unit !== 's' && unit !== 'ms') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `fromTimestamp: unit must be 's' or 'ms', got ${String(unit)}.`,
    );
  }
  let ms: number;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new ToolkitError(
        'INVALID_INPUT',
        `fromTimestamp: ${String(value)} is not a finite number.`,
      );
    }
    ms = unit === 's' ? value * 1000 : value;
  } else if (typeof value === 'string') {
    // The rule: a unix timestamp string is digits only.
    const v = value.trim();
    if (!v || !/^\d+$/.test(v)) {
      throw new ToolkitError(
        'MALFORMED_INPUT',
        `fromTimestamp: "${value}" is not a digits-only unix timestamp.`,
      );
    }
    ms = unit === 's' ? Number(v) * 1000 : Number(v);
  } else {
    throw new ToolkitError(
      'INVALID_INPUT',
      `fromTimestamp: expected a number or digits string, got ${value === null ? 'null' : typeof value}.`,
    );
  }
  const d = toValidDate(ms);
  return {
    ms: d.getTime(),
    s: Math.floor(d.getTime() / 1000),
    iso: d.toISOString(),
    utc: d.toUTCString(),
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
  };
}

export interface DateToTimestamp {
  s: number;
  ms: number;
  iso: string;
}

/** Date (or date-parsable string) → unix seconds and milliseconds. */
export function fromDate(value: Date | string): DateToTimestamp {
  let d: Date;
  if (value instanceof Date) {
    d = value;
  } else if (typeof value === 'string' && value.trim() !== '') {
    d = new Date(value);
  } else {
    throw new ToolkitError('INVALID_INPUT', `fromDate: ${String(value)} is not a valid date.`);
  }
  if (Number.isNaN(d.getTime())) {
    throw new ToolkitError('INVALID_INPUT', `fromDate: ${String(value)} is not a valid date.`);
  }
  return { s: Math.floor(d.getTime() / 1000), ms: d.getTime(), iso: d.toISOString() };
}
