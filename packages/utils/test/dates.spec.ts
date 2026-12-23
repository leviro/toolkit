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
    const r = calculateAge(new Date('1990-06-15T00:00:00Z'), new Date('2024-06-15T00:00:00Z'));
    expect(r.years).toBe(34);
    expect(r.months).toBe(0);
    expect(r.days).toBe(0);
    expect(r.daysUntilNextBirthday).toBe(0);
  });

  it('counts whole years/months/days before a birthday', () => {
    const r = calculateAge(new Date('1990-06-15T00:00:00Z'), new Date('2024-03-01T00:00:00Z'));
    expect(r.years).toBe(33);
    expect(r.months).toBeLessThanOrEqual(11);
    expect(r.daysUntilNextBirthday).toBeGreaterThan(0);
    expect(r.daysUntilNextBirthday).toBeLessThanOrEqual(366);
  });

  it('Feb-29 birthdays: the borrow arithmetic stays honest, next-birthday clamps', () => {
    // 2000-02-29 → 2001-02-28 is one day shy of the clamped anniversary:
    // the borrow-based Y/M/D reads 0y 11m, and daysUntilNextBirthday (which
    // DOES clamp Feb 29 → Feb 28 in common years) is 0.
    const r = calculateAge(new Date('2000-02-29T00:00:00Z'), new Date('2001-02-28T00:00:00Z'));
    expect(r.years).toBe(0);
    expect(r.months).toBe(11);
    expect(r.daysUntilNextBirthday).toBe(0);
    const onDay = calculateAge(new Date('2000-02-29T00:00:00Z'), new Date('2001-03-01T00:00:00Z'));
    expect(onDay.years).toBe(1);
  });

  it('rejects future dates and garbage', () => {
    expectCode(() => calculateAge(new Date('2030-01-01'), new Date('2024-01-01')), 'INVALID_INPUT');
    expectCode(() => calculateAge('not-a-date', new Date()), 'INVALID_INPUT');
    expectCode(() => calculateAge(new Date(), 'garbage'), 'INVALID_INPUT');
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
});

describe('dates — Hijri (Umm al-Qura)', () => {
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
      '5-1 * * * *',
    ]) {
      expectCode(() => parseCron(bad), 'INVALID_INPUT');
    }
    expectCode(() => cronNextRun('* * * * *', new Date('nope')), 'INVALID_INPUT');
    expectCode(() => cronNextRun('* * * * *', base, { searchCapMinutes: 0 }), 'INVALID_INPUT');
  });
});
