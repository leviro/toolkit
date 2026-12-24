/**
 * Duration between two instants: clamped calendar-aware Y/M/D breakdown,
 * remainder chain for H/M/S, and reversal detection.
 *
 * Calendar Y/M/D uses clamped end-of-month arithmetic (identical to
 * `calculateAge`), so month-end spans never produce negative days. Elapsed
 * totals (`totalDays`, `totalHours`, …) measure exact elapsed milliseconds
 * between the two instants.
 */

import { diffYmdClamped, parseCalendarDateInput } from './calendar.js';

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

/** Exact breakdown from `from` to `to`, always non-negative (`reversed` flag). */
export function durationBetween(from: Date | string, to: Date | string): DurationBreakdown {
  const a0 = parseCalendarDateInput(from, 'durationBetween', 'from');
  const b0 = parseCalendarDateInput(to, 'durationBetween', 'to');
  const reverse = b0.getTime() < a0.getTime();
  const a = reverse ? b0 : a0;
  const b = reverse ? a0 : b0;

  const totalMs = b.getTime() - a.getTime();
  const totalSec = Math.floor(totalMs / 1000);
  const totalMin = Math.floor(totalSec / 60);
  const totalHr = Math.floor(totalMin / 60);
  const totalDay = Math.floor(totalHr / 24);

  const ymd = diffYmdClamped(a, b);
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
