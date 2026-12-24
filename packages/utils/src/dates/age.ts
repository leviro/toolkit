/**
 * Age calculator using clamped end-of-month calendar Y/M/D arithmetic,
 * remainder weeks/days split, and DST-immune calendar day totals.
 *
 * Month-end & leap-day policy:
 * - Adding N months clamps to the target month's length (e.g. Jan 31 → Feb 28
 *   is 1 month 0 days; Jan 31 → Mar 1 is 1 month 1 day; Mar 31 → Apr 30 is 1
 *   month 0 days; Feb 29 → Feb 28 in a common year is 1 year 0 days).
 * - Date-only `YYYY-MM-DD` strings are validated as Gregorian dates and
 *   parsed as pure calendar tuples (never through local wall-clock midnight),
 *   so host timezone, DST, and skipped-calendar-day transitions cannot shift
 *   them.
 * - `totalDays` and `daysUntilNextBirthday` count whole calendar days, so
 *   23h/25h DST transitions never introduce off-by-one errors.
 */

import { ToolkitError } from '@leviro/toolkit-core';
import {
  type CalendarDate,
  compareYmd,
  daysInGregorianMonth,
  diffYmdClamped,
  type ParsedCalendarInput,
  parseCalendarInput,
  utcDayMs,
} from './calendar.js';

export interface AgeResult {
  years: number;
  months: number;
  /** Weeks and days are the remainder split. */
  weeks: number;
  days: number;
  totalDays: number;
  totalMonths: number;
  totalWeeks: number;
  /** Whole calendar days until the next birthday (0 = today is the birthday). */
  daysUntilNextBirthday: number;
}

function toCalendarDate(parsed: ParsedCalendarInput): CalendarDate {
  if (parsed.kind === 'date-only') return parsed.date;
  return {
    year: parsed.instant.getFullYear(),
    month0: parsed.instant.getMonth(),
    day: parsed.instant.getDate(),
  };
}

/** Next birthday calendar date, clamping Feb 29 → Feb 28 in common years. */
function nextBirthdayCalendar(birth: CalendarDate, at: CalendarDate): CalendarDate {
  const month0 = birth.month0;
  const birthDay = birth.day;
  const atYear = at.year;
  const atMonth0 = at.month0;
  const atDay = at.day;

  const dayThisYear = Math.min(birthDay, daysInGregorianMonth(atYear, month0));
  if (month0 > atMonth0 || (month0 === atMonth0 && dayThisYear >= atDay)) {
    return { year: atYear, month0, day: dayThisYear };
  }
  const nextYear = atYear + 1;
  return {
    year: nextYear,
    month0,
    day: Math.min(birthDay, daysInGregorianMonth(nextYear, month0)),
  };
}

/**
 * Age at `at` (default: now) of the birth date. Uses calendar arithmetic
 * (date-only `YYYY-MM-DD` strings directly without local wall-clock shifts,
 * `Date`/timestamp inputs in local calendar) with clamped end-of-month rules;
 * a birth in the future of `at` throws `INVALID_INPUT`.
 */
export function calculateAge(birth: Date | string, at?: Date | string): AgeResult {
  const dobParsed = parseCalendarInput(birth, 'calculateAge', 'birth date');
  const nowParsed: ParsedCalendarInput =
    at === undefined
      ? { kind: 'instant', instant: new Date() }
      : parseCalendarInput(at, 'calculateAge', 'reference date');
  const dobYmd = toCalendarDate(dobParsed);
  const nowYmd = toCalendarDate(nowParsed);

  if (
    dobParsed.kind === 'instant' && nowParsed.kind === 'instant'
      ? dobParsed.instant.getTime() > nowParsed.instant.getTime()
      : compareYmd(dobYmd, nowYmd) > 0
  ) {
    throw new ToolkitError('INVALID_INPUT', 'calculateAge: birth date is in the future.');
  }

  const diff = diffYmdClamped(dobYmd, nowYmd);
  const weeks = Math.floor(diff.days / 7);
  const remDays = diff.days % 7;

  const nextBday = nextBirthdayCalendar(dobYmd, nowYmd);
  const nowDayMs = utcDayMs(nowYmd.year, nowYmd.month0, nowYmd.day);
  const nextDayMs = utcDayMs(nextBday.year, nextBday.month0, nextBday.day);
  const daysUntilNextBirthday = Math.max(0, Math.round((nextDayMs - nowDayMs) / 86_400_000));

  return {
    years: diff.years,
    months: diff.months,
    weeks,
    days: remDays,
    totalDays: diff.totalDays,
    totalMonths: diff.totalMonths,
    totalWeeks: Math.floor(diff.totalDays / 7),
    daysUntilNextBirthday,
  };
}
