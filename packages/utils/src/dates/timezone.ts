/**
 * Timezone helpers: `zoneOffsetMs` via `Intl.DateTimeFormat.formatToParts`,
 * DST-aware `wallToInstant`, `offsetLabel`, `getZoneInfo`, and the
 * `findMeetingSlots` overlap solver.
 *
 * ICU assumption (documented): zone data comes from `Intl`. Node 20+ official
 * builds ship full-ICU; every function here fails loudly (`INVALID_INPUT`)
 * rather than guessing when `Intl` rejects a zone or when inputs are invalid.
 *
 * DST policy for `wallToInstant`:
 * - Nonexistent wall-clock times in a spring-forward gap throw `INVALID_INPUT`.
 * - Ambiguous repeated wall-clock times in a fall-back fold resolve
 *   deterministically to the earlier instant (first occurrence).
 */

import { ToolkitError } from '@leviro/toolkit-core';
import { assertOptionsObject } from '../options.js';
import { daysInGregorianMonth } from './calendar.js';

const MIN_YEAR = -271820;
const MAX_YEAR = 275759;
const MAX_CACHED_FORMATTERS = 256;
const FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat>();

interface WallParts {
  astroYear: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  wholeSecMs: number;
}

function getWallFormatter(timeZone: string, fnName: string): Intl.DateTimeFormat {
  if (typeof timeZone !== 'string' || timeZone.trim() === '') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `${fnName}: timeZone must be a non-empty IANA string, got ${String(timeZone)}.`,
    );
  }
  const cached = FORMATTER_CACHE.get(timeZone);
  if (cached) return cached;
  let dtf: Intl.DateTimeFormat;
  try {
    dtf = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      era: 'short',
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
      `${fnName}: unknown or unsupported IANA time zone "${timeZone}".`,
      { details: { timeZone } },
    );
  }
  if (FORMATTER_CACHE.size >= MAX_CACHED_FORMATTERS) {
    const oldest = FORMATTER_CACHE.keys().next().value;
    if (oldest !== undefined) FORMATTER_CACHE.delete(oldest);
  }
  FORMATTER_CACHE.set(timeZone, dtf);
  return dtf;
}

function formatWallParts(date: Date, timeZone: string, fnName: string): WallParts {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new ToolkitError('INVALID_INPUT', `${fnName}: invalid date ${String(date)}.`);
  }
  const dtf = getWallFormatter(timeZone, fnName);
  // Truncate to whole seconds toward -Infinity so input milliseconds never
  // leak into offset arithmetic (Intl formats only down to whole seconds).
  const wholeSecMs = Math.floor(date.getTime() / 1000) * 1000;
  const nums: Record<string, number> = {};
  let era = 'AD';
  for (const part of dtf.formatToParts(new Date(wholeSecMs))) {
    if (part.type === 'era') era = part.value;
    else if (part.type !== 'literal') nums[part.type] = Number(part.value);
  }
  const rawYear = nums.year as number;
  const astroYear = era === 'BC' ? 1 - rawYear : rawYear;
  return {
    astroYear,
    month: nums.month as number,
    day: nums.day as number,
    hour: (nums.hour as number) % 24,
    minute: nums.minute as number,
    second: nums.second as number,
    wholeSecMs,
  };
}

/** Proleptic Gregorian days since Unix epoch (1970-01-01) without Date range overflow. */
function daysFromCivil(year: number, month: number, day: number): number {
  const yr = year - (month <= 2 ? 1 : 0);
  const era = Math.floor(yr / 400);
  const yoe = yr - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function utcInstantMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): number {
  return daysFromCivil(year, month, day) * 86_400_000 + ((hour * 60 + minute) * 60 + second) * 1000;
}

/**
 * Offset of `timeZone` from UTC at `date`, in milliseconds (positive east).
 * Unaffected by sub-second milliseconds on `date`.
 */
export function zoneOffsetMs(date: Date, timeZone: string): number {
  const p = formatWallParts(date, timeZone, 'zoneOffsetMs');
  const asUTC = utcInstantMs(p.astroYear, p.month, p.day, p.hour, p.minute, p.second);
  const offset = asUTC - p.wholeSecMs;
  if (!Number.isFinite(offset)) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `zoneOffsetMs: unable to compute offset for ${date.toISOString()}.`,
    );
  }
  return offset === 0 ? 0 : offset;
}

/**
 * Convert a Gregorian wall-clock time in `timeZone` to a UTC instant.
 *
 * - Rejects invalid Gregorian calendar dates (e.g. Feb 29 in common years,
 *   Feb 31, Apr 31) and non-integer/out-of-range parts with `INVALID_INPUT`.
 * - Nonexistent spring-forward gap times throw `INVALID_INPUT`.
 * - Ambiguous fall-back repeated times resolve deterministically to the
 *   earlier occurrence.
 */
export function wallToInstant(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): Date {
  if (
    typeof year !== 'number' ||
    !Number.isInteger(year) ||
    year < MIN_YEAR ||
    year > MAX_YEAR ||
    typeof month !== 'number' ||
    !Number.isInteger(month) ||
    month < 1 ||
    month > 12 ||
    typeof day !== 'number' ||
    !Number.isInteger(day) ||
    day < 1 ||
    day > daysInGregorianMonth(year, month - 1) ||
    typeof hour !== 'number' ||
    !Number.isInteger(hour) ||
    hour < 0 ||
    hour > 23 ||
    typeof minute !== 'number' ||
    !Number.isInteger(minute) ||
    minute < 0 ||
    minute > 59
  ) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `wallToInstant: invalid wall-clock parts ${String(year)}-${String(month)}-${String(day)} ${String(hour)}:${String(minute)}.`,
    );
  }

  const naive = utcInstantMs(year, month, day, hour, minute, 0);
  const off0 = zoneOffsetMs(new Date(naive), timeZone);
  const off1 = zoneOffsetMs(new Date(naive - off0), timeZone);
  const offBefore = zoneOffsetMs(new Date(naive - 36 * 3600_000), timeZone);
  const offAfter = zoneOffsetMs(new Date(naive + 36 * 3600_000), timeZone);

  const candidates = new Set<number>([off0, off1, offBefore, offAfter]);
  const matches: number[] = [];
  for (const off of candidates) {
    const candMs = naive - off;
    const candDate = new Date(candMs);
    if (Number.isNaN(candDate.getTime())) continue;
    const w = formatWallParts(candDate, timeZone, 'wallToInstant');
    if (
      w.astroYear === year &&
      w.month === month &&
      w.day === day &&
      w.hour === hour &&
      w.minute === minute
    ) {
      matches.push(candMs);
    }
  }

  if (matches.length === 0) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `wallToInstant: wall-clock time ${String(year)}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')} ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} does not exist in "${timeZone}".`,
      { details: { year, month, day, hour, minute, timeZone } },
    );
  }

  matches.sort((a, b) => a - b);
  return new Date(matches[0] as number);
}

/**
 * `GMT+H`, `GMT+H:MM`, or `GMT+H:MM:SS` (for historical sub-minute offsets)
 * label for a zone at `date`. Never produces `-0` or fractional artifacts.
 */
export function offsetLabel(date: Date, timeZone: string): string {
  const rounded = Math.round(zoneOffsetMs(date, timeZone) / 1000);
  const totalSeconds = rounded === 0 ? 0 : rounded;
  const sign = totalSeconds >= 0 ? '+' : '-';
  const absSec = Math.abs(totalSeconds);
  const hh = Math.floor(absSec / 3600);
  const mm = Math.floor((absSec % 3600) / 60);
  const ss = absSec % 60;
  if (ss !== 0) {
    return `GMT${sign}${String(hh)}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
  }
  return `GMT${sign}${String(hh)}${mm !== 0 ? `:${String(mm).padStart(2, '0')}` : ''}`;
}

export interface ZoneInfo {
  timeZone: string;
  /** Offset from UTC in whole minutes (positive east). */
  offsetMinutes: number;
  /** Human label, e.g. `GMT+3`, `GMT+5:30`. */
  offset: string;
  /** `Zone/City` → `City` with underscores spaced. */
  city: string;
}

function parseInstantInput(value: unknown, fnName: string, label: string): Date {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new ToolkitError('INVALID_INPUT', `${fnName}: invalid ${label} Date.`);
    }
    return value;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) return d;
  }
  throw new ToolkitError('INVALID_INPUT', `${fnName}: invalid ${label} ${String(value)}.`);
}

/** Per-zone offset and city summary at `date`. */
export function getZoneInfo(date: Date | string, timeZone: string): ZoneInfo {
  const d = parseInstantInput(date, 'getZoneInfo', 'date');
  const offsetMs = zoneOffsetMs(d, timeZone);
  const roundedMinutes = Math.round(offsetMs / 60_000);
  const offsetMinutes = roundedMinutes === 0 ? 0 : roundedMinutes;
  return {
    timeZone,
    offsetMinutes,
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
  /**
   * Instant to begin searching from (default: now). Candidates start on the
   * first UTC-day-aligned `stepMinutes` boundary `>= from` and walk a
   * bounded 24-hour window.
   */
  from?: Date | string;
  /** Maximum matching slots to return. Positive safe integer, default 96. */
  maxSlots?: number;
}

export interface MeetingSlot {
  instant: Date;
  /** Per-zone wall-clock start label, `HH:MM`. */
  localStarts: Record<string, string>;
}

/**
 * Find meeting start times in a 24-hour window starting at or after `from`
 * where every listed zone is simultaneously inside local business hours
 * (`startHour`–`endHour`, default 09–17) and the whole meeting finishes by
 * `(endHour + 1):00` local time. Returns at most `maxSlots` matching slots.
 */
export function findMeetingSlots(options: MeetingSlotOptions): MeetingSlot[] {
  assertOptionsObject(options, 'findMeetingSlots', true);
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
  for (const z of zones) getWallFormatter(z, 'findMeetingSlots');
  const uniqueZones = [...new Set(zones)];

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
  if (typeof maxSlots !== 'number' || !Number.isSafeInteger(maxSlots) || maxSlots < 1) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `findMeetingSlots: maxSlots must be a positive safe integer, got ${String(maxSlots)}.`,
    );
  }

  const from =
    options.from === undefined
      ? new Date()
      : parseInstantInput(options.from, 'findMeetingSlots', '"from" date');

  // First grid instant >= from, aligned to stepMinutes from 00:00 UTC of from's UTC day.
  const dayStartMs = utcInstantMs(
    from.getUTCFullYear(),
    from.getUTCMonth() + 1,
    from.getUTCDate(),
    0,
    0,
    0,
  );
  const stepMs = stepMinutes * 60_000;
  const firstStepIndex = Math.ceil((from.getTime() - dayStartMs) / stepMs);
  const firstMs = dayStartMs + firstStepIndex * stepMs;

  const slots: MeetingSlot[] = [];
  const durationMs = durationMinutes * 60_000;
  for (let offsetMin = 0; offsetMin < 24 * 60; offsetMin += stepMinutes) {
    const instant = new Date(firstMs + offsetMin * 60_000);
    const endInstant = new Date(instant.getTime() + durationMs);
    if (Number.isNaN(instant.getTime()) || Number.isNaN(endInstant.getTime())) break;
    const localStarts: Record<string, string> = Object.create(null);
    let ok = true;
    for (const zone of uniqueZones) {
      const w = formatWallParts(instant, zone, 'findMeetingSlots');
      if (w.hour < startHour || w.hour > endHour) {
        ok = false;
        break;
      }
      const endW = formatWallParts(endInstant, zone, 'findMeetingSlots');
      const endWallMs = utcInstantMs(
        endW.astroYear,
        endW.month,
        endW.day,
        endW.hour,
        endW.minute,
        endW.second,
      );
      const limitWallMs =
        utcInstantMs(w.astroYear, w.month, w.day, 0, 0, 0) + (endHour + 1) * 3600_000;
      if (endWallMs > limitWallMs) {
        ok = false;
        break;
      }
      localStarts[zone] = `${String(w.hour).padStart(2, '0')}:${String(w.minute).padStart(2, '0')}`;
    }
    if (ok) {
      slots.push({ instant, localStarts });
      if (slots.length >= maxSlots) break;
    }
  }
  return slots;
}
