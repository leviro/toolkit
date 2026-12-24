/**
 * Duration between two instants: clamped calendar-aware Y/M/D breakdown,
 * remainder chain for H/M/S, and reversal detection.
 *
 * Calendar Y/M/D uses clamped end-of-month UTC arithmetic (reconciling
 * time-of-day borrow so midnight crossings never inflate days/months/years),
 * and date-only `YYYY-MM-DD` strings are normalized to UTC midnight so spans
 * are independent of host timezone and DST. Elapsed totals (`totalDays`,
 * `totalHours`, …) measure exact elapsed milliseconds between the two instants.
 */

import { type CalendarDate, diffYmdClamped, parseCalendarInput, utcDayMs } from './calendar.js';

export interface DurationBreakdown {
  years: number;
  months: number;
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
  weeks: number;
  totalDays: number;
  totalHours: number;
  totalMinutes: number;
  totalSeconds: number;
  totalMs: number;
  /** True when the inputs were swapped because `to` preceded `from`. */
  reversed: boolean;
}

function utcTimeOfDayMs(d: Date): number {
  return (
    ((d.getUTCHours() * 60 + d.getUTCMinutes()) * 60 + d.getUTCSeconds()) * 1000 +
    d.getUTCMilliseconds()
  );
}

/** Exact breakdown from `from` to `to`, always non-negative (`reversed` flag). */
export function durationBetween(from: Date | string, to: Date | string): DurationBreakdown {
  const aParsed = parseCalendarInput(from, 'durationBetween', 'from');
  const bParsed = parseCalendarInput(to, 'durationBetween', 'to');
  const aMs = aParsed.kind === 'date-only' ? aParsed.utcMs : aParsed.instant.getTime();
  const bMs = bParsed.kind === 'date-only' ? bParsed.utcMs : bParsed.instant.getTime();

  const reverse = bMs < aMs;
  const loMs = reverse ? bMs : aMs;
  const hiMs = reverse ? aMs : bMs;
  const loDate = new Date(loMs);
  const hiDate = new Date(hiMs);

  const totalMs = hiMs - loMs;
  const totalSec = Math.floor(totalMs / 1000);
  const totalMin = Math.floor(totalSec / 60);
  const totalHr = Math.floor(totalMin / 60);
  const totalDay = Math.floor(totalHr / 24);

  const loYmd: CalendarDate = {
    year: loDate.getUTCFullYear(),
    month0: loDate.getUTCMonth(),
    day: loDate.getUTCDate(),
  };
  let hiYmd: CalendarDate = {
    year: hiDate.getUTCFullYear(),
    month0: hiDate.getUTCMonth(),
    day: hiDate.getUTCDate(),
  };
  if (utcTimeOfDayMs(hiDate) < utcTimeOfDayMs(loDate)) {
    const borrowed = new Date(utcDayMs(hiYmd.year, hiYmd.month0, hiYmd.day) - 86_400_000);
    hiYmd = {
      year: borrowed.getUTCFullYear(),
      month0: borrowed.getUTCMonth(),
      day: borrowed.getUTCDate(),
    };
  }

  const ymd = diffYmdClamped(loYmd, hiYmd);
  return {
    years: ymd.years,
    months: ymd.months,
    days: ymd.days,
    hours: totalHr % 24,
    minutes: totalMin % 60,
    seconds: totalSec % 60,
    weeks: Math.floor(totalDay / 7),
    totalDays: totalDay,
    totalHours: totalHr,
    totalMinutes: totalMin,
    totalSeconds: totalSec,
    totalMs,
    reversed: reverse,
  };
}
