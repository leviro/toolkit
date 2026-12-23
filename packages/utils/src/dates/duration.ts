/**
 * Duration between two instants — ported from Toolbay `DurationCalculator.tsx`
 * (inventory #36): same calendar-aware Y/M/D breakdown (borrowing the previous
 * month's length exactly like `diffYMD`), same remainder chain for
 * H/M/S, reversal detection. Toolkit: typed validation; DST note — inputs are
 * instants, so the breakdown is calendar arithmetic in each Date's LOCAL
 * timezone; a span crossing a DST shift counts wall-clock difference, which
 * is what the Toolbay tool showed and what users of a date tool expect.
 */

import { ToolkitError } from '@leviro/toolkit-core';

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

function toDate(value: Date | string, label: string): Date {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `durationBetween: ${label} is not a valid date (${String(value)}).`,
    );
  }
  return d;
}

/** Calendar-aware Y/M/D difference, ported from Toolbay's `diffYMD`. */
function diffYMD(from: Date, to: Date): { y: number; mo: number; d: number } {
  let y = to.getFullYear() - from.getFullYear();
  let mo = to.getMonth() - from.getMonth();
  let d = to.getDate() - from.getDate();
  if (d < 0) {
    mo--;
    d += new Date(to.getFullYear(), to.getMonth(), 0).getDate();
  }
  if (mo < 0) {
    y--;
    mo += 12;
  }
  return { y, mo, d };
}

/** Exact breakdown from `from` to `to`, always non-negative (reversed flag). */
export function durationBetween(from: Date | string, to: Date | string): DurationBreakdown {
  const a0 = toDate(from, 'from');
  const b0 = toDate(to, 'to');
  const reverse = b0 < a0;
  const a = reverse ? b0 : a0;
  const b = reverse ? a0 : b0;

  const totalMs = b.getTime() - a.getTime();
  const totalSec = Math.floor(totalMs / 1000);
  const totalMin = Math.floor(totalSec / 60);
  const totalHr = Math.floor(totalMin / 60);
  const totalDay = Math.floor(totalHr / 24);

  const ymd = diffYMD(a, b);
  return {
    years: ymd.y,
    months: ymd.mo,
    days: ymd.d,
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
