/**
 * Shared Gregorian calendar helpers for `/dates` (`age`, `duration`, `timezone`).
 *
 * Parses date-only `YYYY-MM-DD` strings directly into validated Gregorian
 * calendar tuples (`CalendarDate`) + UTC midnight epochs without local
 * wall-clock midnight (so host DST / skipped-calendar-day transitions never
 * shift or fail date-only arithmetic), guards against JS `Date`'s
 * `0..99 -> 1900..1999` mapping via `setUTCFullYear`, and implements clamped
 * end-of-month calendar Y/M/D arithmetic so month-end spans never produce
 * negative borrow remainders.
 */

import { ToolkitError } from '@leviro/toolkit-core';

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface CalendarDate {
  year: number;
  month0: number;
  day: number;
}

export type ParsedCalendarInput =
  { kind: 'date-only'; date: CalendarDate; utcMs: number } | { kind: 'instant'; instant: Date };

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

const MONTH_LENGTHS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

/** Days in Gregorian month (`month0` is 0-indexed: 0 = Jan, 11 = Dec). */
export function daysInGregorianMonth(year: number, month0: number): number {
  if (month0 === 1 && isLeapYear(year)) return 29;
  return MONTH_LENGTHS[month0] ?? 0;
}

/** UTC midnight epoch ms for `(year, month0, day)` without 0..99 year shift. */
export function utcDayMs(year: number, month0: number, day: number): number {
  const d = new Date(0);
  d.setUTCFullYear(year, month0, day);
  d.setUTCHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * Parse `Date | string` for calendar utilities.
 * - `YYYY-MM-DD` strings are validated against the Gregorian calendar and
 *   returned as a pure calendar tuple + UTC midnight ms (never local midnight).
 * - Other strings and `Date` instances must be valid dates; non-Date/non-string
 *   values fail with `INVALID_INPUT`.
 */
export function parseCalendarInput(
  value: unknown,
  fnName: string,
  label: string,
): ParsedCalendarInput {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new ToolkitError('INVALID_INPUT', `${fnName}: ${label} is not a valid date.`);
    }
    return { kind: 'instant', instant: value };
  }
  if (typeof value !== 'string') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `${fnName}: ${label} must be a Date or string, got ${value === null ? 'null' : typeof value}.`,
    );
  }
  const trimmed = value.trim();
  if (trimmed === '') {
    throw new ToolkitError('INVALID_INPUT', `${fnName}: ${label} is not a valid date ("").`);
  }
  const m = DATE_ONLY_RE.exec(trimmed);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    if (month < 1 || month > 12 || day < 1 || day > daysInGregorianMonth(year, month - 1)) {
      throw new ToolkitError(
        'INVALID_INPUT',
        `${fnName}: ${label} is not a valid calendar date (${trimmed}).`,
      );
    }
    const utcMs = utcDayMs(year, month - 1, day);
    if (Number.isNaN(utcMs)) {
      throw new ToolkitError(
        'INVALID_INPUT',
        `${fnName}: date ${trimmed} is outside the representable Date range.`,
      );
    }
    return { kind: 'date-only', date: { year, month0: month - 1, day }, utcMs };
  }
  const d = new Date(trimmed);
  if (Number.isNaN(d.getTime())) {
    throw new ToolkitError('INVALID_INPUT', `${fnName}: ${label} is not a valid date (${value}).`);
  }
  return { kind: 'instant', instant: d };
}

function addMonthsClamped(
  year: number,
  month0: number,
  day: number,
  deltaMonths: number,
): CalendarDate {
  const absMonth = year * 12 + month0 + deltaMonths;
  const targetYear = Math.floor(absMonth / 12);
  const targetMonth0 = ((absMonth % 12) + 12) % 12;
  const targetDay = Math.min(day, daysInGregorianMonth(targetYear, targetMonth0));
  return { year: targetYear, month0: targetMonth0, day: targetDay };
}

export function compareYmd(a: CalendarDate, b: CalendarDate): number {
  return a.year - b.year || a.month0 - b.month0 || a.day - b.day;
}

export interface ClampedYmdDiff {
  years: number;
  months: number;
  days: number;
  totalMonths: number;
  totalDays: number;
}

/**
 * Clamped end-of-month calendar Y/M/D difference from `from` to `to`
 * (precondition: `compareYmd(from, to) <= 0`).
 *
 * Adding `totalMonths` months to `from` clamps the day to the target month's
 * length (e.g. Jan 31 + 1 month = Feb 28/29, Mar 31 + 1 month = Apr 30).
 * Remainder `days` and `totalDays` are exact calendar-day counts computed via
 * UTC-normalized midnight epochs so DST 23h/25h days never skew day counts.
 */
export function diffYmdClamped(from: CalendarDate, to: CalendarDate): ClampedYmdDiff {
  const { year: fy, month0: fm, day: fd } = from;
  const { year: ty, month0: tm, day: td } = to;

  let totalMonths = Math.max(0, (ty - fy) * 12 + (tm - fm));
  let anchor = addMonthsClamped(fy, fm, fd, totalMonths);
  if (totalMonths > 0 && compareYmd(anchor, to) > 0) {
    totalMonths -= 1;
    anchor = addMonthsClamped(fy, fm, fd, totalMonths);
  }

  const anchorMs = utcDayMs(anchor.year, anchor.month0, anchor.day);
  const targetMs = utcDayMs(ty, tm, td);
  const originMs = utcDayMs(fy, fm, fd);
  const days = Math.max(0, Math.round((targetMs - anchorMs) / 86_400_000));
  const totalDays = Math.max(0, Math.round((targetMs - originMs) / 86_400_000));

  return {
    years: Math.floor(totalMonths / 12),
    months: totalMonths % 12,
    days,
    totalMonths,
    totalDays,
  };
}
