/**
 * Timezone helpers — logic ported from Toolbay `TimezonePlanner.tsx`
 * (inventory #49): `zoneOffsetMs` via `Intl.DateTimeFormat.formatToParts`,
 * the two-pass `wallToInstant` correction, and the GMT offset label — all
 * verbatim semantics. Toolkit adds the meeting-overlap solver as a pure
 * function and typed validation.
 *
 * ICU assumption (documented, per the inventory's risk column): zone data
 * comes from `Intl`. Node 20+ official builds ship full-ICU; a small-ICU
 * build (some distro/node builds) may lack zones beyond UTC. Every function
 * here fails loudly (`INVALID_INPUT`) rather than guessing when Intl rejects
 * a zone.
 */

import { ToolkitError } from '@leviro/toolkit-core';

/** Offset of `timeZone` from UTC at `date`, in milliseconds. Ported. */
export function zoneOffsetMs(date: Date, timeZone: string): number {
  if (Number.isNaN(date.getTime())) {
    throw new ToolkitError('INVALID_INPUT', `zoneOffsetMs: invalid date ${String(date)}.`);
  }
  let dtf: Intl.DateTimeFormat;
  try {
    dtf = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    throw new ToolkitError(
      'INVALID_INPUT',
      `zoneOffsetMs: unknown or unsupported IANA time zone "${timeZone}".`,
      {
        details: { timeZone },
      },
    );
  }
  const p: Record<string, number> = {};
  for (const part of dtf.formatToParts(date)) {
    if (part.type !== 'literal') p[part.type] = Number(part.value);
  }
  const asUTC = Date.UTC(
    p.year as number,
    (p.month as number) - 1,
    p.day as number,
    (p.hour as number) % 24,
    p.minute as number,
    p.second as number,
  );
  return asUTC - date.getTime();
}

/** Convert a wall-clock time in `timeZone` to an instant. Ported (two-pass). */
export function wallToInstant(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): Date {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    month < 1 ||
    month > 12 ||
    !Number.isInteger(day) ||
    day < 1 ||
    day > 31 ||
    !Number.isInteger(hour) ||
    hour < 0 ||
    hour > 23 ||
    !Number.isInteger(minute) ||
    minute < 0 ||
    minute > 59
  ) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `wallToInstant: invalid wall-clock parts ${String(year)}-${String(month)}-${String(day)} ${String(hour)}:${String(minute)}.`,
    );
  }
  const naive = Date.UTC(year, month - 1, day, hour, minute);
  let instant = naive - zoneOffsetMs(new Date(naive), timeZone);
  instant = naive - zoneOffsetMs(new Date(instant), timeZone);
  return new Date(instant);
}

/** `GMT+5:30`-style label for a zone at a date. Ported. */
export function offsetLabel(date: Date, timeZone: string): string {
  const off = zoneOffsetMs(date, timeZone) / 60000;
  const sign = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  const hh = Math.floor(abs / 60);
  const mm = abs % 60;
  return `GMT${sign}${hh}${mm ? `:${String(mm).padStart(2, '0')}` : ''}`;
}

export interface ZoneInfo {
  timeZone: string;
  /** Offset from UTC in minutes (positive east). */
  offsetMinutes: number;
  /** Human label, e.g. `GMT+3`. */
  offset: string;
  /** `Zone/City` → `City` with underscores spaced. */
  city: string;
}

/** Everything the planner UI showed per zone, as one call. */
export function getZoneInfo(date: Date | string, timeZone: string): ZoneInfo {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) {
    throw new ToolkitError('INVALID_INPUT', `getZoneInfo: invalid date ${String(date)}.`);
  }
  return {
    timeZone,
    offsetMinutes: zoneOffsetMs(d, timeZone) / 60000,
    offset: offsetLabel(d, timeZone),
    city: timeZone.split('/').pop()?.replace(/_/g, ' ') ?? timeZone,
  };
}

export interface MeetingSlotOptions {
  /** IANA zones that must all be inside business hours. At least 2. */
  zones: string[];
  /** Meeting length in minutes. Default 30. */
  durationMinutes?: number;
  /** Earliest acceptable LOCAL start hour per zone (inclusive). Default 9. */
  startHour?: number;
  /** Latest acceptable LOCAL start hour per zone (inclusive). Default 17. */
  endHour?: number;
  /** Grid step in minutes for candidate starts. Default 30. */
  stepMinutes?: number;
  /** The day to search, as a `YYYY-MM-DD` date in each zone's own calendar —
   * evaluated from `from` (default: now). Default: today. */
  from?: Date | string;
  /** Maximum candidate starts to evaluate (CPU guard). Default 96 (a day at 15-min steps). */
  maxSlots?: number;
}

export interface MeetingSlot {
  instant: Date;
  /** Per-zone wall-clock start label, `HH:MM`. */
  localStarts: Record<string, string>;
}

function localHHMM(date: Date, timeZone: string): string {
  const dtf = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const p: Record<string, string> = {};
  for (const part of dtf.formatToParts(date)) {
    if (part.type !== 'literal') p[part.type] = part.value;
  }
  return `${String((Number(p.hour) + 0) % 24).padStart(2, '0')}:${p.minute}`;
}

/**
 * Find meeting start times where every listed zone is simultaneously inside
 * local business hours (`startHour`–`endHour`, default 09–17) and the whole
 * meeting fits before each zone's local `endHour` + duration. Candidates
 * walk a fixed grid from `from`; the result is capped, never unbounded.
 */
export function findMeetingSlots(options: MeetingSlotOptions): MeetingSlot[] {
  const {
    zones,
    durationMinutes = 30,
    startHour = 9,
    endHour = 17,
    stepMinutes = 30,
    maxSlots = 96,
  } = options;

  if (!Array.isArray(zones) || zones.length < 2) {
    throw new ToolkitError('INVALID_INPUT', 'findMeetingSlots: at least two zones are required.');
  }
  if (!Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 1440) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `findMeetingSlots: durationMinutes must be an integer in [1, 1440], got ${String(durationMinutes)}.`,
    );
  }
  if (
    !Number.isInteger(startHour) ||
    !Number.isInteger(endHour) ||
    startHour < 0 ||
    endHour > 23 ||
    startHour > endHour
  ) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `findMeetingSlots: hours must satisfy 0 <= start <= end <= 23, got ${String(startHour)}–${String(endHour)}.`,
    );
  }
  if (!Number.isInteger(stepMinutes) || stepMinutes < 1 || stepMinutes > 1440) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `findMeetingSlots: stepMinutes must be an integer in [1, 1440], got ${String(stepMinutes)}.`,
    );
  }

  const from =
    options.from === undefined
      ? new Date()
      : options.from instanceof Date
        ? options.from
        : new Date(options.from);
  if (Number.isNaN(from.getTime())) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `findMeetingSlots: invalid "from" date ${String(options.from)}.`,
    );
  }

  const slots: MeetingSlot[] = [];
  // Grid anchored at the top of `from`'s hour in UTC; the same instant is
  // checked against every zone's own wall clock.
  const anchor = Date.UTC(
    from.getUTCFullYear(),
    from.getUTCMonth(),
    from.getUTCDate(),
    from.getUTCHours(),
    0,
    0,
    0,
  );
  const candidates = Math.min(maxSlots, (24 * 60) / stepMinutes);
  for (let i = 0; i < candidates; i++) {
    const instant = new Date(anchor + i * stepMinutes * 60_000);
    const localStarts: Record<string, string> = {};
    let ok = true;
    for (const zone of zones) {
      const offMin = zoneOffsetMs(instant, zone) / 60000;
      // Shift to the zone's wall clock, THEN fold into [0, 24h). The second
      // `%` is load-bearing: without it a negative-shifted zone lands at
      // negative minutes and every hour test below fails for the whole day
      // (measured: zero slots returned for overlapping business hours).
      const shifted = instant.getTime() + offMin * 60_000;
      const localMs = ((shifted % 86_400_000) + 86_400_000) % 86_400_000;
      const localMinutes = localMs / 60_000;
      const hour = Math.floor(localMinutes / 60);
      const startOfDayMinutes = hour * 60 + (localMinutes % 60);
      const endOfMeeting = startOfDayMinutes + durationMinutes;
      if (hour < startHour || hour > endHour || endOfMeeting > (endHour + 1) * 60) {
        ok = false;
        break;
      }
      localStarts[zone] = localHHMM(instant, zone);
    }
    if (ok) slots.push({ instant, localStarts });
    if (slots.length >= maxSlots) break;
  }
  return slots;
}
