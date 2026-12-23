/**
 * Age calculator — ported from Toolbay `AgeCalculator.tsx` (inventory #35):
 * same borrow-based Y/M/D algorithm (the `new Date(y, m, 0)` trick for the
 * previous month's day count), same weeks split, same next-birthday rule
 * (this year's occurrence, or next year's if already past). Toolkit changes:
 * typed validation including the future-date rule, an injectable reference
 * date (tests and timezones need determinism — `Date.now()` in a library is
 * a flake generator), and Feb-29 birthdays clamp to Feb 28 in common years
 * (documented; the Toolbay UI let `setFullYear` silently roll Feb 29 to
 * Mar 1 in common years — this is a deliberate, tested difference).
 */

import { ToolkitError } from '@leviro/toolkit-core';

export interface AgeResult {
  years: number;
  months: number;
  /** Weeks and days are the remainder split, like the Toolbay UI. */
  weeks: number;
  days: number;
  totalDays: number;
  totalMonths: number;
  totalWeeks: number;
  /** Whole days until the next birthday (0 = today is the birthday). */
  daysUntilNextBirthday: number;
}

function toDate(value: Date | string, label: string): Date {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `calculateAge: ${label} is not a valid date (${String(value)}).`,
    );
  }
  return d;
}

/** Next birthday's month/day, clamping Feb 29 → Feb 28 in common years. */
function nextBirthdayDate(birth: Date, at: Date): Date {
  const month = birth.getMonth();
  const day = birth.getDate();
  const candidate = new Date(
    at.getFullYear(),
    month,
    Math.min(day, daysInMonth(at.getFullYear(), month)),
  );
  if (candidate.getTime() < startOfDay(at)) {
    const y = at.getFullYear() + 1;
    return new Date(y, month, Math.min(day, daysInMonth(y, month)));
  }
  return candidate;
}

function daysInMonth(year: number, month: number): number {
  return new Date(year, month + 1, 0).getDate();
}

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/**
 * Age at `at` (default: now) of the birth date. Local-timezone calendar
 * arithmetic, matching the Toolbay tool; a birth in the future of `at` is
 * `INVALID_INPUT`, as in the original.
 */
export function calculateAge(birth: Date | string, at?: Date | string): AgeResult {
  const dob = toDate(birth, 'birth date');
  const now = at === undefined ? new Date() : toDate(at, 'reference date');
  if (dob.getTime() > now.getTime()) {
    throw new ToolkitError('INVALID_INPUT', 'calculateAge: birth date is in the future.');
  }

  let years = now.getFullYear() - dob.getFullYear();
  let monthsDiff = now.getMonth() - dob.getMonth();
  let days = now.getDate() - dob.getDate();
  if (days < 0) {
    monthsDiff--;
    days += new Date(now.getFullYear(), now.getMonth(), 0).getDate();
  }
  if (monthsDiff < 0) {
    years--;
    monthsDiff += 12;
  }

  const totalDays = Math.floor((now.getTime() - dob.getTime()) / (1000 * 60 * 60 * 24));
  const weeks = Math.floor(days / 7);
  const remDays = days % 7;

  const nextBday = nextBirthdayDate(dob, now);
  const daysUntilNextBirthday = Math.ceil(
    (nextBday.getTime() - startOfDay(now)) / (1000 * 60 * 60 * 24),
  );

  return {
    years,
    months: monthsDiff,
    weeks,
    days: remDays,
    totalDays,
    totalMonths: years * 12 + monthsDiff,
    totalWeeks: Math.floor(totalDays / 7),
    daysUntilNextBirthday,
  };
}
