/**
 * `/prayer-times` — Islamic prayer times via the OPTIONAL peer `adhan@^4`
 * (MIT). The astronomy is adhan's, not reimplemented here: prayer-time
 * calculation has enough edge cases (asr conventions, high latitudes,
 * twilight angles per method) that a second implementation would be a
 * second source of wrong answers.
 *
 * Rules this module keeps:
 *
 * - `adhan` loads lazily. Importing this subpath costs nothing; calling a
 *   function without the peer is a typed `ENGINE_MISSING` — never a crash
 *   at import, never a silent fallback calculation. There IS no fallback:
 *   a wrong prayer time is worse than an error.
 * - Coordinates are validated (finite, in range); a date defaults to now.
 * - The method and madhab are the caller's choice, defaulted to Umm
 *   al-Qura and Shafi. The result names what was used — a prayer time without its
 *   method is an unattributable number.
 */
import { ToolkitError } from '@leviro/toolkit-core';
import { inRange } from './calculators/number.js';

/**
 * adhan calculation methods this wrapper exposes by name — exactly adhan@^4's
 * `CalculationMethod` keys (verified against the installed package; adhan has
 * no 'MWL'/'ISNA' aliases, it uses MuslimWorldLeague/NorthAmerica).
 */
export const PRAYER_METHODS = [
  'UmmAlQura',
  'MuslimWorldLeague',
  'Egyptian',
  'Karachi',
  'NorthAmerica',
  'Dubai',
  'Qatar',
  'Kuwait',
  'MoonsightingCommittee',
  'Singapore',
  'Turkey',
  'Tehran',
] as const;
export type PrayerMethod = (typeof PRAYER_METHODS)[number];

export type Madhab = 'Shafi' | 'Hanafi';

export interface PrayerTimesInput {
  latitude: unknown;
  longitude: unknown;
  /** Instant to compute for. Default: now. */
  date?: Date;
  /** Calculation method. Default 'UmmAlQura'. */
  method?: PrayerMethod;
  /** Asr juristic school. Default 'Shafi'. */
  madhab?: Madhab;
}

export interface PrayerTimesResult {
  fajr: Date;
  sunrise: Date;
  dhuhr: Date;
  asr: Date;
  maghrib: Date;
  isha: Date;
  /** Attribution: which method and school produced these times. */
  method: PrayerMethod;
  madhab: Madhab;
}

// Non-literal specifier on purpose: adhan is an OPTIONAL peer and is absent
// from this workspace's type graph unless installed, so tsc must not resolve
// it at compile time. The runtime import is a normal `import('adhan')`.
const ADHAN_SPECIFIER: string = 'adhan';

interface AdhanModule {
  Coordinates: new (latitude: number, longitude: number) => unknown;
  PrayerTimes: new (
    coordinates: unknown,
    date: Date,
    method: unknown,
    madhab?: unknown,
  ) => Record<string, Date> & { method?: unknown };
  CalculationMethod: Record<string, () => unknown>;
  Madhab: Record<string, unknown>;
}

async function loadAdhan(): Promise<AdhanModule> {
  try {
    const mod = (await import(ADHAN_SPECIFIER)) as { default?: AdhanModule } & AdhanModule;
    const ns = (mod.default ?? mod) as AdhanModule;
    if (
      typeof ns?.Coordinates !== 'function' ||
      typeof ns?.PrayerTimes !== 'function' ||
      typeof ns?.CalculationMethod !== 'object'
    ) {
      throw new Error('the adhan module did not expose the expected surface');
    }
    return ns;
  } catch (err) {
    if (err instanceof ToolkitError) throw err;
    throw new ToolkitError(
      'ENGINE_MISSING',
      "The 'adhan' package is not installed. Install it (e.g. `npm install adhan`) to use @leviro/toolkit-utils/prayer-times.",
      { cause: err },
    );
  }
}

/**
 * Prayer times for one instant. Throws `ENGINE_MISSING` without the peer,
 * `INVALID_INPUT` for bad coordinates/method/madhab.
 */
export async function calculatePrayerTimes(input: PrayerTimesInput): Promise<PrayerTimesResult> {
  if (!input || typeof input !== 'object') {
    throw new ToolkitError('INVALID_INPUT', 'calculatePrayerTimes: expected an input object.');
  }
  const lat = inRange(input.latitude, 'latitude', -90, 90);
  const lng = inRange(input.longitude, 'longitude', -180, 180);
  if (
    input.date !== undefined &&
    (!(input.date instanceof Date) || Number.isNaN(input.date.getTime()))
  ) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `calculatePrayerTimes: invalid date ${String(input.date)}.`,
    );
  }
  const date = input.date ?? new Date();
  const method = input.method ?? 'UmmAlQura';
  if (!(PRAYER_METHODS as readonly string[]).includes(method)) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `calculatePrayerTimes: unknown method "${String(method)}". Known: ${PRAYER_METHODS.join(', ')}.`,
    );
  }
  const madhab = input.madhab ?? 'Shafi';
  if (madhab !== 'Shafi' && madhab !== 'Hanafi') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `calculatePrayerTimes: madhab must be 'Shafi' or 'Hanafi', got ${String(madhab)}.`,
    );
  }

  const adhan = await loadAdhan();
  const methodFactory = adhan.CalculationMethod[method];
  if (typeof methodFactory !== 'function') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `calculatePrayerTimes: this adhan build has no method "${method}".`,
    );
  }
  const coordinates = new adhan.Coordinates(lat, lng);
  const times = new adhan.PrayerTimes(coordinates, date, methodFactory());
  // Hanafi asr shifts the threshold later; adhan models it via its Madhab map.
  if (madhab === 'Hanafi' && typeof adhan.Madhab?.Hanafi !== 'undefined') {
    const hanafi = new adhan.PrayerTimes(coordinates, date, methodFactory(), adhan.Madhab.Hanafi);
    const pick = (name: string): Date => {
      const d = hanafi[name];
      if (!(d instanceof Date) || Number.isNaN(d.getTime())) {
        throw new ToolkitError(
          'PROCESSING_FAILED',
          `calculatePrayerTimes: adhan returned no ${name} time.`,
        );
      }
      return d;
    };
    return {
      fajr: pick('fajr'),
      sunrise: pick('sunrise'),
      dhuhr: pick('dhuhr'),
      asr: pick('asr'),
      maghrib: pick('maghrib'),
      isha: pick('isha'),
      method,
      madhab,
    };
  }
  const pick = (name: string): Date => {
    const d = (times as Record<string, Date>)[name];
    if (!(d instanceof Date) || Number.isNaN(d.getTime())) {
      throw new ToolkitError(
        'PROCESSING_FAILED',
        `calculatePrayerTimes: adhan returned no ${name} time.`,
      );
    }
    return d;
  };
  return {
    fajr: pick('fajr'),
    sunrise: pick('sunrise'),
    dhuhr: pick('dhuhr'),
    asr: pick('asr'),
    maghrib: pick('maghrib'),
    isha: pick('isha'),
    method,
    madhab,
  };
}
