/**
 * `/dates` — age, duration, timestamps, timezone meeting slots, Hijri and
 * cron. Determinism comes from injected dates; the cron helper is exercised
 * against expressions whose next fire is hand-computable, plus the
 * never-fires LIMIT_EXCEEDED path.
 */

import { isToolkitError } from '@leviro/toolkit-core';
import { describe, expect, it } from 'vitest';
import { calculateAge } from '../src/dates/age.js';
import { cronNextRun, parseCron } from '../src/dates/cron.js';
import { durationBetween } from '../src/dates/duration.js';
import { gregorianToHijri, hijriToGregorian } from '../src/dates/hijri.js';
import { fromDate, fromTimestamp } from '../src/dates/timestamp.js';
import {
  findMeetingSlots,
  getZoneInfo,
  offsetLabel,
  wallToInstant,
  zoneOffsetMs,
} from '../src/dates/timezone.js';

function expectCode(fn: () => unknown, code: string): void {
  let err: unknown = null;
  try {
    fn();
  } catch (e) {
    err = e;
  }
  expect(isToolkitError(err)).toBe(true);
  if (isToolkitError(err)) expect(err.code).toBe(code);
}

describe('dates — calculateAge', () => {
  it('an exact birthday reads as zero remainder', () => {
    const r = calculateAge('1990-06-15', '2024-06-15');
    expect(r.years).toBe(34);
    expect(r.months).toBe(0);
    expect(r.days).toBe(0);
    expect(r.daysUntilNextBirthday).toBe(0);

    const explicit = calculateAge(new Date(1990, 5, 15), new Date(2024, 5, 15));
    expect(explicit.years).toBe(34);
    expect(explicit.months).toBe(0);
    expect(explicit.days).toBe(0);
    expect(explicit.daysUntilNextBirthday).toBe(0);
  });

  it('counts whole years/months/days before a birthday', () => {
    const r = calculateAge(new Date('1990-06-15T00:00:00Z'), new Date('2024-03-01T00:00:00Z'));
    expect(r.years).toBe(33);
    expect(r.months).toBeLessThanOrEqual(11);
    expect(r.daysUntilNextBirthday).toBeGreaterThan(0);
    expect(r.daysUntilNextBirthday).toBeLessThanOrEqual(366);
  });

  it('Feb-29 birthdays: clamped end-of-month Y/M/D matches clamped next-birthday', () => {
    // 2000-02-29 → 2001-02-28 clamps Feb 29 → Feb 28 in common years, so both
    // Y/M/D age and daysUntilNextBirthday treat Feb 28 as the 1-year anniversary.
    const r = calculateAge('2000-02-29', '2001-02-28');
    expect(r.years).toBe(1);
    expect(r.months).toBe(0);
    expect(r.days).toBe(0);
    expect(r.daysUntilNextBirthday).toBe(0);
    const onDay = calculateAge('2000-02-29', '2001-03-01');
    expect(onDay.years).toBe(1);
    expect(onDay.days).toBe(1);
  });

  it('rejects future dates and garbage', () => {
    expectCode(() => calculateAge(new Date('2030-01-01'), new Date('2024-01-01')), 'INVALID_INPUT');
    expectCode(() => calculateAge('not-a-date', new Date()), 'INVALID_INPUT');
    expectCode(() => calculateAge(new Date(), 'garbage'), 'INVALID_INPUT');
  });

  it('month-end dates never produce negative weeks or days', () => {
    const r = calculateAge('2025-01-31', '2025-03-01');
    expect(r.years).toBe(0);
    expect(r.months).toBe(1);
    expect(r.weeks).toBe(0);
    expect(r.days).toBe(1);
    expect(r.totalMonths).toBe(1);
    expect(r.totalDays).toBe(29);
    expect(r.totalWeeks).toBe(4);

    const janToFebEnd = calculateAge('2025-01-31', '2025-02-28');
    expect(janToFebEnd).toMatchObject({
      years: 0,
      months: 1,
      weeks: 0,
      days: 0,
      totalDays: 28,
      totalMonths: 1,
      totalWeeks: 4,
    });

    const marToAprEnd = calculateAge('2025-03-31', '2025-04-30');
    expect(marToAprEnd).toMatchObject({
      years: 0,
      months: 1,
      weeks: 0,
      days: 0,
      totalDays: 30,
      totalMonths: 1,
      totalWeeks: 4,
    });

    const leapJanToFeb = calculateAge('2024-01-31', '2024-02-29');
    expect(leapJanToFeb).toMatchObject({
      years: 0,
      months: 1,
      weeks: 0,
      days: 0,
      totalDays: 29,
      totalMonths: 1,
      totalWeeks: 4,
    });
  });

  it('date-only strings are parsed in local calendar without UTC shift and validated', () => {
    const sameDay = calculateAge('2025-01-31', new Date(2025, 0, 31));
    expect(sameDay).toMatchObject({
      years: 0,
      months: 0,
      weeks: 0,
      days: 0,
      totalDays: 0,
      totalMonths: 0,
      totalWeeks: 0,
      daysUntilNextBirthday: 0,
    });
    const oneDay = calculateAge('2025-01-31', new Date(2025, 1, 1));
    expect(oneDay).toMatchObject({
      years: 0,
      months: 0,
      weeks: 0,
      days: 1,
      totalDays: 1,
    });
    const oldDate = calculateAge('0050-01-15', '2050-01-15');
    expect(oldDate.years).toBe(2000);
    expect(oldDate.days).toBe(0);

    expectCode(() => calculateAge('2025-02-29', '2025-03-01'), 'INVALID_INPUT');
    expectCode(() => calculateAge('2025-02-31', '2025-03-01'), 'INVALID_INPUT');
    expectCode(() => calculateAge(null as never, '2025-03-01'), 'INVALID_INPUT');
    expectCode(() => calculateAge('2025-01-01', 123 as never), 'INVALID_INPUT');
  });

  it('daysUntilNextBirthday and totalDays remain consistent across birthdays and leap years', () => {
    const beforeLeapBday = calculateAge('2000-02-29', '2004-02-28');
    expect(beforeLeapBday.years).toBe(3);
    expect(beforeLeapBday.months).toBe(11);
    expect(beforeLeapBday.daysUntilNextBirthday).toBe(1);

    const onLeapBday = calculateAge('2000-02-29', '2004-02-29');
    expect(onLeapBday).toMatchObject({
      years: 4,
      months: 0,
      weeks: 0,
      days: 0,
      daysUntilNextBirthday: 0,
    });

    const dayAfterCommon = calculateAge('2000-02-29', '2001-03-01');
    expect(dayAfterCommon.daysUntilNextBirthday).toBe(364);

    // Calendar-day totalDays across spring-forward DST (23h day in TZ=America/New_York on 2025-03-09)
    const dstSpan = calculateAge(new Date(2025, 2, 1), new Date(2025, 2, 10));
    expect(dstSpan.totalDays).toBe(9);
    expect(dstSpan.days).toBe(2);
    expect(dstSpan.weeks).toBe(1);
    expect(dstSpan.daysUntilNextBirthday).toBe(356);
  });

  it('date-only strings stay accurate across IDL skipped calendar days (Kiritimati/Apia)', () => {
    // Pacific/Kiritimati skipped 1994-12-31; Pacific/Apia skipped 2011-12-30.
    const kiritimati = calculateAge('1994-12-30', '1994-12-31');
    expect(kiritimati.days).toBe(1);
    expect(kiritimati.totalDays).toBe(1);

    const apia = calculateAge('2011-12-29', '2011-12-31');
    expect(apia.days).toBe(2);
    expect(apia.totalDays).toBe(2);
  });
});

describe('dates — durationBetween', () => {
  it('breaks a known span into components', () => {
    const d = durationBetween(new Date('2024-01-01T00:00:00Z'), new Date('2024-03-03T02:04:06Z'));
    expect(d.totalDays).toBe(62);
    expect(d.hours).toBe(2);
    expect(d.minutes).toBe(4);
    expect(d.seconds).toBe(6);
  });

  it('is order-insensitive (reversed inputs stay non-negative)', () => {
    const a = durationBetween(new Date('2024-01-01'), new Date('2024-01-11'));
    const b = durationBetween(new Date('2024-01-11'), new Date('2024-01-01'));
    expect(a.totalDays).toBe(10);
    expect(b.totalDays).toBe(10);
  });

  it('rejects invalid dates', () => {
    expectCode(() => durationBetween('nope', new Date()), 'INVALID_INPUT');
    expectCode(() => durationBetween(null as never, new Date()), 'INVALID_INPUT');
  });

  it('avoids negative days on month-end spans', () => {
    const d = durationBetween('2025-01-31', '2025-03-01');
    expect(d.years).toBe(0);
    expect(d.months).toBe(1);
    expect(d.days).toBeGreaterThanOrEqual(0);
    expect(d.days).toBe(1);
  });

  it('does not inflate days/months at midnight crossings and stays TZ/DST-independent for date-only', () => {
    const twoSec = durationBetween('2024-01-01T23:59:59Z', '2024-01-02T00:00:01Z');
    expect(twoSec).toMatchObject({
      years: 0,
      months: 0,
      days: 0,
      hours: 0,
      minutes: 0,
      seconds: 2,
      totalDays: 0,
      totalSeconds: 2,
    });

    const monthBorrow = durationBetween('2024-01-01T23:59:59Z', '2024-02-01T00:00:01Z');
    expect(monthBorrow).toMatchObject({
      years: 0,
      months: 0,
      days: 30,
      hours: 0,
      minutes: 0,
      seconds: 2,
    });

    const dstDateOnly = durationBetween('2025-03-09', '2025-03-10');
    expect(dstDateOnly).toMatchObject({
      years: 0,
      months: 0,
      days: 1,
      hours: 0,
      totalDays: 1,
      totalHours: 24,
      totalSeconds: 86_400,
    });
  });
});

describe('dates — timestamps', () => {
  it('fromDate matches the known unix epoch for 2024-01-01T00:00:00Z', () => {
    const t = fromDate(new Date('2024-01-01T00:00:00Z'));
    expect(t.s).toBe(1_704_067_200);
    expect(t.ms).toBe(1_704_067_200_000);
    expect(t.iso).toBe('2024-01-01T00:00:00.000Z');
  });

  it('fromTimestamp round-trips and splits units', () => {
    const parts = fromTimestamp(1_704_067_200);
    expect(parts.iso).toBe('2024-01-01T00:00:00.000Z');
    expect(parts.year).toBe(2024);
    const ms = fromTimestamp('1704067200123', { unit: 'ms' });
    expect(ms.iso).toBe('2024-01-01T00:00:00.123Z');
  });

  it('rejects garbage and bad units', () => {
    expectCode(() => fromTimestamp('abc'), 'MALFORMED_INPUT');
    expectCode(() => fromTimestamp(Number.POSITIVE_INFINITY), 'INVALID_INPUT');
    expectCode(() => fromTimestamp(1, { unit: 'ns' as never }), 'INVALID_INPUT');
    expectCode(() => fromDate('definitely not a date'), 'INVALID_INPUT');
    expectCode(() => fromTimestamp(null as never), 'INVALID_INPUT');
    expectCode(() => fromDate(null as never), 'INVALID_INPUT');
  });
});

describe('dates — timezone', () => {
  it('zoneOffsetMs and offsetLabel know Riyadh and UTC', () => {
    const d = new Date('2024-06-15T12:00:00Z');
    expect(zoneOffsetMs(d, 'Asia/Riyadh')).toBe(3 * 3600_000);
    expect(zoneOffsetMs(d, 'UTC')).toBe(0);
    expect(offsetLabel(d, 'Asia/Riyadh')).toBe('GMT+3');
    expect(offsetLabel(d, 'Asia/Kolkata')).toBe('GMT+5:30');
    expect(offsetLabel(d, 'America/New_York')).toBe('GMT-4'); // DST in June
  });

  it('wallToInstant inverts zoneOffsetMs (two-pass, DST-safe)', () => {
    const instant = wallToInstant(2024, 7, 1, 14, 30, 'Asia/Riyadh');
    expect(instant.toISOString()).toBe('2024-07-01T11:30:00.000Z');
  });

  it('getZoneInfo bundles the per-zone facts', () => {
    const info = getZoneInfo('2024-01-15T00:00:00Z', 'Europe/London');
    expect(info.timeZone).toBe('Europe/London');
    expect(info.offsetMinutes).toBe(0); // GMT in January
    expect(info.offset).toBe('GMT+0');
  });

  it('rejects unknown zones and bad dates', () => {
    expectCode(() => zoneOffsetMs(new Date(), 'Mars/Olympus'), 'INVALID_INPUT');
    expectCode(() => zoneOffsetMs(new Date('nope'), 'UTC'), 'INVALID_INPUT');
    expectCode(() => zoneOffsetMs(null as never, 'UTC'), 'INVALID_INPUT');
    expectCode(() => zoneOffsetMs(new Date(), '' as never), 'INVALID_INPUT');
    expectCode(() => zoneOffsetMs(new Date(), undefined as never), 'INVALID_INPUT');
    expectCode(() => getZoneInfo(null as never, 'UTC'), 'INVALID_INPUT');
  });

  it('zoneOffsetMs ignores input milliseconds and formats half/quarter/DST offsets without -0', () => {
    const withMs = new Date('2026-01-05T12:00:00.500Z');
    expect(zoneOffsetMs(withMs, 'UTC')).toBe(0);
    expect(zoneOffsetMs(new Date('2026-01-05T12:00:00.999Z'), 'Asia/Kolkata')).toBe(5.5 * 3600_000);
    expect(offsetLabel(withMs, 'UTC')).toBe('GMT+0');
    expect(offsetLabel(withMs, 'Asia/Kathmandu')).toBe('GMT+5:45');
    expect(offsetLabel(withMs, 'America/St_Johns')).toBe('GMT-3:30');
    expect(offsetLabel(new Date('2026-07-05T12:00:00.500Z'), 'America/St_Johns')).toBe('GMT-2:30');
    expect(offsetLabel(withMs, 'Pacific/Chatham')).toBe('GMT+13:45');
    expect(offsetLabel(new Date('2026-07-05T12:00:00.500Z'), 'Pacific/Chatham')).toBe('GMT+12:45');

    const utcInfo = getZoneInfo(withMs, 'UTC');
    expect(Object.is(utcInfo.offsetMinutes, 0)).toBe(true);
    expect(utcInfo.offset).toBe('GMT+0');

    const stJohns = getZoneInfo(withMs, 'America/St_Johns');
    expect(stJohns.offsetMinutes).toBe(-210);
    expect(stJohns.offset).toBe('GMT-3:30');
    expect(stJohns.city).toBe('St Johns');

    const early = new Date('0050-01-01T12:00:00.250Z');
    expect(zoneOffsetMs(early, 'UTC')).toBe(0);

    // Near ±8.64e15 Date bounds: must not overflow to NaN / GMT+0.
    const maxDate = new Date(8.64e15);
    expect(zoneOffsetMs(maxDate, 'Asia/Tokyo')).toBe(9 * 3600_000);
    expect(offsetLabel(maxDate, 'Asia/Tokyo')).toBe('GMT+9');
    expect(getZoneInfo(maxDate, 'Asia/Tokyo').offsetMinutes).toBe(540);

    const minDate = new Date(-8.64e15);
    const minOff = zoneOffsetMs(minDate, 'America/New_York');
    expect(Number.isFinite(minOff)).toBe(true);
    expect(minOff).not.toBe(0);
    expect(offsetLabel(minDate, 'America/New_York')).not.toBe('GMT+0');
  });

  it('wallToInstant validates Gregorian dates and handles DST gaps/folds deterministically', () => {
    expectCode(() => wallToInstant(2025, 2, 31, 12, 0, 'UTC'), 'INVALID_INPUT');
    expectCode(() => wallToInstant(2025, 2, 29, 12, 0, 'UTC'), 'INVALID_INPUT');
    expectCode(() => wallToInstant(2025, 4, 31, 12, 0, 'UTC'), 'INVALID_INPUT');
    expectCode(() => wallToInstant(2024.5, 1, 1, 0, 0, 'UTC'), 'INVALID_INPUT');
    expectCode(() => wallToInstant(2024, 2, 29, 12, 0, ''), 'INVALID_INPUT');

    // Leap day valid
    expect(wallToInstant(2024, 2, 29, 12, 0, 'UTC').toISOString()).toBe('2024-02-29T12:00:00.000Z');
    // Half-hour and quarter-hour zones
    expect(wallToInstant(2026, 1, 5, 18, 15, 'Asia/Kathmandu').toISOString()).toBe(
      '2026-01-05T12:30:00.000Z',
    );
    // Spring-forward nonexistent time in America/New_York (2025-03-09 02:30)
    expectCode(() => wallToInstant(2025, 3, 9, 2, 30, 'America/New_York'), 'INVALID_INPUT');
    // Fall-back ambiguous time chooses the earlier occurrence consistently across +/- zones
    const nyFold = wallToInstant(2025, 11, 2, 1, 30, 'America/New_York');
    expect(nyFold.toISOString()).toBe('2025-11-02T05:30:00.000Z'); // EDT (-4)
    expect(offsetLabel(nyFold, 'America/New_York')).toBe('GMT-4');

    const nzFold = wallToInstant(2025, 4, 6, 2, 30, 'Pacific/Auckland');
    expect(nzFold.toISOString()).toBe('2025-04-05T13:30:00.000Z'); // NZDT (+13)
    expect(offsetLabel(nzFold, 'Pacific/Auckland')).toBe('GMT+13');
  });

  it('findMeetingSlots finds an overlap inside both zones business hours', () => {
    // 09:00–17:00 in Riyadh (UTC+3) and London (UTC+0 in winter): the overlap
    // is 09:00–14:00 Riyadh = 06:00–11:00 London, so starts 09:00–11:00 London.
    const slots = findMeetingSlots({
      zones: ['Asia/Riyadh', 'Europe/London'],
      durationMinutes: 30,
      from: '2024-01-15',
    });
    expect(slots.length).toBeGreaterThan(0);
    for (const slot of slots) {
      const london = slot.localStarts['Europe/London'] ?? '';
      const hour = Number(london.slice(0, 2));
      expect(hour).toBeGreaterThanOrEqual(9);
      expect(hour).toBeLessThan(17);
      const riyadhHour = (hour + 3) % 24;
      expect(riyadhHour).toBeGreaterThanOrEqual(9);
      expect(riyadhHour).toBeLessThan(17 + 1); // start may sit late; meeting must fit 17:00? contract says start < endHour
      expect(slot.instant instanceof Date).toBe(true);
      expect(Number.isNaN(slot.instant.getTime())).toBe(false);
    }
  });

  it('returns no slots when the windows cannot meet', () => {
    // 08:00–09:00 local windows: Riyadh 08–09 (+03) = 05–06 UTC; London 08–09
    // UTC — disjoint, so no start satisfies both.
    const slots = findMeetingSlots({
      zones: ['Asia/Riyadh', 'Europe/London'],
      durationMinutes: 30,
      startHour: 8,
      endHour: 9,
      from: '2024-01-15',
    });
    expect(slots).toEqual([]);
  });

  it('findMeetingSlots never returns instants before from and searches full 24h despite small maxSlots', () => {
    const offGridFrom = new Date('2024-01-15T09:07:30.500Z');
    const slots = findMeetingSlots({
      zones: ['Europe/London', 'UTC'],
      durationMinutes: 30,
      stepMinutes: 30,
      from: offGridFrom,
    });
    expect(slots.length).toBeGreaterThan(0);
    expect(slots[0]?.instant.toISOString()).toBe('2024-01-15T09:30:00.000Z');
    for (const s of slots) {
      expect(s.instant.getTime()).toBeGreaterThanOrEqual(offGridFrom.getTime());
    }

    const withSmallCap = findMeetingSlots({
      zones: ['Asia/Riyadh', 'Europe/London'],
      from: '2024-01-15T00:00:00Z',
      maxSlots: 3,
    });
    expect(withSmallCap).toHaveLength(3);
    // Riyadh 09–17 (+3) = 06–14Z, London 09–17 (+0) = 09–17Z → overlap starts at 09:00Z
    expect(withSmallCap[0]?.instant.toISOString()).toBe('2024-01-15T09:00:00.000Z');
    expect(withSmallCap[0]?.localStarts['Asia/Riyadh']).toBe('12:00');
    expect(withSmallCap[0]?.localStarts['Europe/London']).toBe('09:00');

    // DST transition day (2025-03-09 spring-forward in America/New_York, now EDT -4 while London is +0)
    const dstSlots = findMeetingSlots({
      zones: ['America/New_York', 'Europe/London'],
      from: '2025-03-09T12:00:00Z',
      maxSlots: 2,
    });
    expect(dstSlots).toHaveLength(2);
    expect(dstSlots[0]?.instant.toISOString()).toBe('2025-03-09T13:00:00.000Z');
    expect(dstSlots[0]?.localStarts['America/New_York']).toBe('09:00');
    expect(dstSlots[0]?.localStarts['Europe/London']).toBe('13:00');

    // Exact 23:00 start with 60-minute duration fits before 24:00 when endHour=23
    const midnightEdge = findMeetingSlots({
      zones: ['UTC', 'Europe/London'],
      startHour: 23,
      endHour: 23,
      durationMinutes: 60,
      stepMinutes: 30,
      from: '2024-01-15T23:00:00Z',
    });
    expect(midnightEdge).toHaveLength(1);
    expect(midnightEdge[0]?.localStarts.UTC).toBe('23:00');
  });

  it('findMeetingSlots validates options, maxSlots, zones and from types', () => {
    expectCode(
      () => findMeetingSlots({ zones: ['UTC', 'Europe/London'], maxSlots: 0 }),
      'INVALID_INPUT',
    );
    expectCode(
      () => findMeetingSlots({ zones: ['UTC', 'Europe/London'], maxSlots: -2 }),
      'INVALID_INPUT',
    );
    expectCode(
      () => findMeetingSlots({ zones: ['UTC', 'Europe/London'], maxSlots: 1.5 }),
      'INVALID_INPUT',
    );
    expectCode(
      () => findMeetingSlots({ zones: ['UTC', 'Europe/London'], maxSlots: Number.NaN }),
      'INVALID_INPUT',
    );
    expectCode(() => findMeetingSlots({ zones: ['UTC', 'Invalid/Zone'] }), 'INVALID_INPUT');
    expectCode(() => findMeetingSlots({ zones: ['UTC', ''] }), 'INVALID_INPUT');
    expectCode(
      () => findMeetingSlots({ zones: ['UTC', 'Europe/London'], from: null as never }),
      'INVALID_INPUT',
    );

    // Duplicate zones are handled safely
    const dup = findMeetingSlots({
      zones: ['Asia/Riyadh', 'Asia/Riyadh', 'Europe/London'],
      from: '2024-01-15T00:00:00Z',
      maxSlots: 2,
    });
    expect(dup).toHaveLength(2);
    expect(dup[0]?.localStarts['Asia/Riyadh']).toBe('12:00');
    expect(dup[0]?.localStarts['Europe/London']).toBe('09:00');

    // Mid-meeting DST spring-forward: 01:30 EST + 60 min ends at 03:30 EDT (> 03:00),
    // so only 01:00 EST (ending 03:00 EDT) fits on 2025-03-09.
    const dstMid = findMeetingSlots({
      zones: ['America/New_York', 'America/Toronto'],
      startHour: 1,
      endHour: 2,
      durationMinutes: 60,
      from: '2025-03-09T06:00:00Z',
    });
    expect(dstMid.map((s) => s.instant.toISOString())).not.toContain('2025-03-09T06:30:00.000Z');
    expect(dstMid.map((s) => s.instant.toISOString())).toContain('2025-03-09T06:00:00.000Z');

    expectCode(() => findMeetingSlots(null as never), 'INVALID_INPUT');
    expectCode(() => findMeetingSlots([] as never), 'INVALID_INPUT');
    expectCode(() => fromTimestamp(1, null as never), 'INVALID_INPUT');
  });
});

describe('dates — Hijri (Umm al-Qura)', () => {
  it('preserves negative years for pre-Hijri dates', () => {
    const pre = gregorianToHijri('0600-01-01T00:00:00Z');
    expect(pre.year).toBeLessThan(0);
    expect(pre.year).toBe(-23);
  });
  it('round-trips a recent date within ±1 day (ICU caveat)', () => {
    const g = new Date('2025-06-15T12:00:00Z');
    const h = gregorianToHijri(g);
    expect(h.year).toBeGreaterThanOrEqual(1446);
    expect(h.month).toBeGreaterThanOrEqual(1);
    expect(h.month).toBeLessThanOrEqual(12);
    const back = hijriToGregorian(h);
    expect(Math.abs(back.getTime() - g.getTime())).toBeLessThanOrEqual(86_400_000);
  });

  it('rejects out-of-range Hijri parts', () => {
    expectCode(() => hijriToGregorian({ year: 0, month: 1, day: 1 }), 'INVALID_INPUT');
    expectCode(() => hijriToGregorian({ year: 1446, month: 13, day: 1 }), 'INVALID_INPUT');
    expectCode(() => hijriToGregorian({ year: 1446, month: 1, day: 31 }), 'INVALID_INPUT');
    expectCode(() => gregorianToHijri('nonsense'), 'INVALID_INPUT');
    expectCode(() => gregorianToHijri(null as never), 'INVALID_INPUT');
    expectCode(() => hijriToGregorian(null as never), 'INVALID_INPUT');
  });
});

describe('dates — cron', () => {
  const base = new Date('2024-01-01T00:00:00Z'); // Monday

  it('parses the five classic fields', () => {
    const c = parseCron('*/15 9-17 * * 1-5');
    expect([...c.minutes].sort((a, b) => a - b)).toEqual([0, 15, 30, 45]);
    expect([...c.hours]).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17]);
    expect(c.daysOfMonth.size).toBe(31);
    expect([...c.daysOfWeek].sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it('normalises day-of-week 7 onto 0 (Sunday)', () => {
    const c = parseCron('0 0 * * 7');
    expect(c.daysOfWeek.has(0)).toBe(true);
    expect(c.daysOfWeek.has(7)).toBe(false);
  });

  it('nextRun fires at the expected UTC minute', () => {
    expect(cronNextRun('0 12 * * *', base).toISOString()).toBe('2024-01-01T12:00:00.000Z');
    expect(cronNextRun('* * * * *', base).toISOString()).toBe('2024-01-01T00:01:00.000Z');
    expect(cronNextRun('*/15 * * * *', new Date('2024-01-01T00:07:30Z')).toISOString()).toBe(
      '2024-01-01T00:15:00.000Z',
    );
    // Monday expression from Monday 00:00 → same day 13:45.
    expect(cronNextRun('45 13 * * 1', base).toISOString()).toBe('2024-01-01T13:45:00.000Z');
  });

  it('honours the classic dom/dow OR rule', () => {
    // Both restricted → either may fire. The 15th OR any Friday.
    const next = cronNextRun('0 0 15 * 5', base);
    // Next Friday after 2024-01-01 is 2024-01-05.
    expect(next.toISOString()).toBe('2024-01-05T00:00:00.000Z');
    // dom `*` + dow restricted → only dow constrains.
    expect(cronNextRun('0 0 * * 0', base).toISOString()).toBe('2024-01-07T00:00:00.000Z');
  });

  it('an expression that can never fire is LIMIT_EXCEEDED, not a wrong answer', () => {
    let err: unknown = null;
    try {
      cronNextRun('0 0 30 2 *', base, { searchCapMinutes: 1000 });
    } catch (e) {
      err = e;
    }
    expect(isToolkitError(err)).toBe(true);
    if (isToolkitError(err)) expect(err.code).toBe('LIMIT_EXCEEDED');
  });

  it('rejects malformed expressions with typed INVALID_INPUT', () => {
    for (const bad of [
      '',
      'not a cron',
      '* * * *',
      '* * * * * *',
      '61 * * * *',
      '* 24 * * *',
      '0 0 L * *',
      'MON * * * *',
      '*/0 * * * *',
      '*/2/3 * * * *',
      '5-1 * * * *',
    ]) {
      expectCode(() => parseCron(bad), 'INVALID_INPUT');
    }
    expectCode(() => cronNextRun('* * * * *', new Date('nope')), 'INVALID_INPUT');
    expectCode(() => cronNextRun('* * * * *', null as never), 'INVALID_INPUT');
    expectCode(() => cronNextRun('* * * * *', base, { searchCapMinutes: 0 }), 'INVALID_INPUT');
    expectCode(() => cronNextRun('* * * * *', base, { searchCapMinutes: 1.5 }), 'INVALID_INPUT');
    expectCode(() => cronNextRun('* * * * *', base, null as never), 'INVALID_INPUT');
  });
});
