/**
 * `/prayer-times` — the optional `adhan` peer (devDep here, MIT): real
 * calculation against known coordinates, typed ENGINE_MISSING when the peer
 * is absent, and input validation that happens BEFORE any engine load.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { calculatePrayerTimes, PRAYER_METHODS } from '../src/prayer-times.js';

// Duck-typed on purpose: the ENGINE_MISSING test re-imports the module after
// vi.resetModules(), so its ToolkitError comes from a different module
// instance than this file's import — instanceof fails across the copies.
async function codeOf(fn: () => Promise<unknown>): Promise<string | null> {
  try {
    await fn();
    return null;
  } catch (e) {
    const code = (e as { code?: unknown })?.code;
    return typeof code === 'string' ? code : `NON_TOOLKIT: ${String(e)}`;
  }
}

afterEach(() => {
  vi.doUnmock('adhan');
  vi.resetModules();
});

describe('prayer-times — real engine (adhan devDep)', () => {
  it('computes Makkah prayer times in chronological order with attribution', async () => {
    // Makkah, 2024-06-21 (summer solstice — the longest-day edge for Fajr/Isha).
    const r = await calculatePrayerTimes({
      latitude: 21.4225,
      longitude: 39.8262,
      date: new Date('2024-06-21T12:00:00Z'),
    });
    const order = [r.fajr, r.sunrise, r.dhuhr, r.asr, r.maghrib, r.isha];
    for (const t of order) {
      expect(t instanceof Date).toBe(true);
      expect(Number.isNaN(t.getTime())).toBe(false);
    }
    for (let i = 1; i < order.length; i++) {
      expect((order[i] as Date).getTime()).toBeGreaterThan((order[i - 1] as Date).getTime());
    }
    // All times fall on the computed local day (Makkah is UTC+3, so 12:00Z is
    // 15:00 local — same calendar day).
    for (const t of order) {
      expect(t.getUTCDate()).toBeGreaterThanOrEqual(21);
    }
    // Attribution is part of the result: a prayer time without its method is
    // an unattributable number.
    expect(r.method).toBe('UmmAlQura');
    expect(r.madhab).toBe('Shafi');
  });

  it('Hanafi asr is strictly later than Shafi asr', async () => {
    const base = { latitude: 30.0444, longitude: 31.2357, date: new Date('2024-03-21T12:00:00Z') };
    const shafi = await calculatePrayerTimes(base);
    const hanafi = await calculatePrayerTimes({ ...base, madhab: 'Hanafi' });
    expect(hanafi.asr.getTime()).toBeGreaterThan(shafi.asr.getTime());
    expect(hanafi.madhab).toBe('Hanafi');
  });

  it('honours an explicit method', async () => {
    const r = await calculatePrayerTimes({
      latitude: 51.5074,
      longitude: -0.1278,
      date: new Date('2024-03-20T12:00:00Z'),
      method: 'MuslimWorldLeague',
    });
    expect(r.method).toBe('MuslimWorldLeague');
    expect(PRAYER_METHODS).toContain('MuslimWorldLeague');
  });
});

describe('prayer-times — validation before engine load', () => {
  it('bad coordinates/method/madhab/date are typed without touching the engine', async () => {
    expect(await codeOf(() => calculatePrayerTimes({ latitude: 91, longitude: 0 }))).toBe(
      'INVALID_INPUT',
    );
    expect(await codeOf(() => calculatePrayerTimes({ latitude: 0, longitude: 181 }))).toBe(
      'INVALID_INPUT',
    );
    expect(await codeOf(() => calculatePrayerTimes({ latitude: 'abc', longitude: 0 }))).toBe(
      'INVALID_INPUT',
    );
    expect(
      await codeOf(() =>
        calculatePrayerTimes({ latitude: 0, longitude: 0, method: 'BikiniBottom' as never }),
      ),
    ).toBe('INVALID_INPUT');
    expect(
      await codeOf(() =>
        calculatePrayerTimes({ latitude: 0, longitude: 0, madhab: 'Maliki' as never }),
      ),
    ).toBe('INVALID_INPUT');
    expect(
      await codeOf(() =>
        calculatePrayerTimes({ latitude: 0, longitude: 0, date: new Date('nope') }),
      ),
    ).toBe('INVALID_INPUT');
    expect(await codeOf(() => calculatePrayerTimes(null as never))).toBe('INVALID_INPUT');
    expect(await codeOf(() => calculatePrayerTimes([] as never))).toBe('INVALID_INPUT');
    expect(
      await codeOf(() =>
        calculatePrayerTimes({ latitude: 0, longitude: 0, date: '2024-06-21' as never }),
      ),
    ).toBe('INVALID_INPUT');
  });
});

describe('prayer-times — missing engine', () => {
  it('a missing adhan peer is a typed ENGINE_MISSING, never a fallback calculation', async () => {
    vi.resetModules();
    vi.doMock('adhan', () => {
      throw new Error("Cannot find module 'adhan'");
    });
    const mod = await import('../src/prayer-times.js');
    expect(
      await codeOf(() => mod.calculatePrayerTimes({ latitude: 21.4225, longitude: 39.8262 })),
    ).toBe('ENGINE_MISSING');
  });
});
