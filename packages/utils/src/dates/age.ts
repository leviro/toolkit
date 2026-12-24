/**
 * Age calculator using clamped end-of-month calendar Y/M/D arithmetic,
 * remainder weeks/days split, and DST-immune calendar day totals.
 *
 * Month-end & leap-day policy:
 * - Adding N months clamps to the target month's length (e.g. Jan 31 → Feb 28
 *   is 1 month 0 days; Jan 31 → Mar 1 is 1 month 1 day; Mar 31 → Apr 30 is 1
 *   month 0 days; Feb 29 → Feb 28 in a common year is 1 year 0 days).
 * - Date-only `YYYY-MM-DD` strings are validated as Gregorian dates and
 *   parsed in the local calendar (never shifted by UTC midnight).
 * - `totalDays` and `daysUntilNextBirthday` count whole calendar days, so
 *   23h/25h DST transitions never introduce off-by-one errors.
 */

import { ToolkitError } from '@leviro/toolkit-core';
import {
  daysInGregorianMonth,
  diffYmdClamped,
  parseCalendarDateInput,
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

/** Next birthday calendar date, clamping Feb 29 → Feb 28 in common years. */
function nextBirthdayCalendar(
  birth: Date,
  at: Date,
): { year: number; month0: number; day: number } {
  const month0 = birth.getMonth();
  const birthDay = birth.getDate();
  const atYear = at.getFullYear();
  const atMonth0 = at.getMonth();
  const atDay = at.getDate();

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
 * Age at `at` (default: now) of the birth date. Uses local calendar
 * arithmetic with clamped end-of-month rules; a birth in the future of `at`
 * throws `INVALID_INPUT`.
 */
export function calculateAge(birth: Date | string, at?: Date | string): AgeResult {
  const dob = parseCalendarDateInput(birth, 'calculateAge', 'birth date');
  const now =
    at === undefined ? new Date() : parseCalendarDateInput(at, 'calculateAge', 'reference date');
  if (dob.getTime() > now.getTime()) {
    throw new ToolkitError('INVALID_INPUT', 'calculateAge: birth date is in the future.');
  }

  const diff = diffYmdClamped(dob, now);
  const weeks = Math.floor(diff.days / 7);
  const remDays = diff.days % 7;

  const nextBday = nextBirthdayCalendar(dob, now);
  const nowDayMs = utcDayMs(now.getFullYear(), now.getMonth(), now.getDate());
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
