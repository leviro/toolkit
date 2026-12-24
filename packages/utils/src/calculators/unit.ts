/**
 * Unit conversion — length/mass/temperature/volume/data/time tables
 * as pure functions with typed validation.
 *
 * Temperature is the one non-linear family (offsets and scale factors), so
 * it gets its own functions; everything else is a linear factor to a base
 * unit. Conversions are exact within double arithmetic; a `precision`
 * option rounds the REPORTED value (the default keeps full precision).
 */
import { ToolkitError } from '@leviro/toolkit-core';
import { assertOptionsObject } from '../options.js';
import { finiteNumber, roundTo } from './number.js';

export const LENGTH_UNITS = ['mm', 'cm', 'm', 'km', 'in', 'ft', 'yd', 'mi'] as const;
export type LengthUnit = (typeof LENGTH_UNITS)[number];

export const MASS_UNITS = ['mg', 'g', 'kg', 't', 'oz', 'lb', 'st'] as const;
export type MassUnit = (typeof MASS_UNITS)[number];

export const VOLUME_UNITS = ['ml', 'l', 'tsp', 'tbsp', 'fl-oz', 'cup', 'pt', 'gal'] as const;
export type VolumeUnit = (typeof VOLUME_UNITS)[number];

export const DATA_UNITS = [
  'bit',
  'byte',
  'KB',
  'MB',
  'GB',
  'TB',
  'KiB',
  'MiB',
  'GiB',
  'TiB',
] as const;
export type DataUnit = (typeof DATA_UNITS)[number];

export const TIME_UNITS = ['ms', 's', 'min', 'h', 'day', 'week'] as const;
export type TimeUnit = (typeof TIME_UNITS)[number];

export type TemperatureUnit = 'c' | 'f' | 'k';

/** Factors to each family's base unit (m, g, ml, bit, s). */
const LENGTH: Record<LengthUnit, number> = {
  mm: 0.001,
  cm: 0.01,
  m: 1,
  km: 1000,
  in: 0.0254,
  ft: 0.3048,
  yd: 0.9144,
  mi: 1609.344,
};

const MASS: Record<MassUnit, number> = {
  mg: 0.000_001,
  g: 0.001,
  kg: 1,
  t: 1000,
  oz: 0.028_349_523_125,
  lb: 0.453_592_37,
  st: 6.350_293_18,
};

// US customary; the imperial gallon is a different number
// and is deliberately NOT offered rather than being confused with it.
const VOLUME: Record<VolumeUnit, number> = {
  ml: 1,
  l: 1000,
  tsp: 4.928_921_593_75,
  tbsp: 14.786_764_781_25,
  'fl-oz': 29.573_529_562_5,
  cup: 236.588_236_5,
  pt: 473.176_473,
  gal: 3785.411_784,
};

// SI (decimal) and IEC (binary) share one table — KB and KiB are different
// units and the tool says which is which instead of guessing.
const DATA: Record<DataUnit, number> = {
  bit: 1 / 8,
  byte: 1,
  KB: 1000,
  MB: 1000 ** 2,
  GB: 1000 ** 3,
  TB: 1000 ** 4,
  KiB: 1024,
  MiB: 1024 ** 2,
  GiB: 1024 ** 3,
  TiB: 1024 ** 4,
};

const TIME: Record<TimeUnit, number> = {
  ms: 0.001,
  s: 1,
  min: 60,
  h: 3600,
  day: 86_400,
  week: 604_800,
};

export interface ConvertOptions {
  /** Decimal places for the reported value. Default: full precision. */
  precision?: number;
}

function resolvePrecision(options: ConvertOptions | undefined, fnName: string): number {
  assertOptionsObject(options, fnName);
  const p = options?.precision;
  if (p === undefined) return -1;
  if (!Number.isInteger(p) || p < 0 || p > 15) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `precision must be an integer in [0, 15], got ${String(p)}.`,
    );
  }
  return p;
}

function linearConvert(
  value: number,
  from: string,
  to: string,
  table: Record<string, number>,
  name: string,
  precision: number,
): number {
  const factorFrom = Object.hasOwn(table, from) ? table[from] : undefined;
  const factorTo = Object.hasOwn(table, to) ? table[to] : undefined;
  if (factorFrom === undefined) {
    throw new ToolkitError('INVALID_INPUT', `${name}: unknown source unit "${String(from)}".`, {
      details: { from },
    });
  }
  if (factorTo === undefined) {
    throw new ToolkitError('INVALID_INPUT', `${name}: unknown target unit "${String(to)}".`, {
      details: { to },
    });
  }
  const result = (value * factorFrom) / factorTo;
  return precision >= 0 ? roundTo(result, precision) : result;
}

export function convertLength(
  value: unknown,
  from: LengthUnit,
  to: LengthUnit,
  options?: ConvertOptions,
): number {
  return linearConvert(
    finiteNumber(value, 'length'),
    from,
    to,
    LENGTH,
    'convertLength',
    resolvePrecision(options, 'convertLength'),
  );
}

export function convertMass(
  value: unknown,
  from: MassUnit,
  to: MassUnit,
  options?: ConvertOptions,
): number {
  return linearConvert(
    finiteNumber(value, 'mass'),
    from,
    to,
    MASS,
    'convertMass',
    resolvePrecision(options, 'convertMass'),
  );
}

export function convertVolume(
  value: unknown,
  from: VolumeUnit,
  to: VolumeUnit,
  options?: ConvertOptions,
): number {
  return linearConvert(
    finiteNumber(value, 'volume'),
    from,
    to,
    VOLUME,
    'convertVolume',
    resolvePrecision(options, 'convertVolume'),
  );
}

export function convertData(
  value: unknown,
  from: DataUnit,
  to: DataUnit,
  options?: ConvertOptions,
): number {
  return linearConvert(
    finiteNumber(value, 'data'),
    from,
    to,
    DATA,
    'convertData',
    resolvePrecision(options, 'convertData'),
  );
}

export function convertTime(
  value: unknown,
  from: TimeUnit,
  to: TimeUnit,
  options?: ConvertOptions,
): number {
  return linearConvert(
    finiteNumber(value, 'time'),
    from,
    to,
    TIME,
    'convertTime',
    resolvePrecision(options, 'convertTime'),
  );
}

/** Celsius → Fahrenheit / Kelvin (and the inverses), with absolute-zero guards. */
export function convertTemperature(
  value: unknown,
  from: TemperatureUnit,
  to: TemperatureUnit,
  options?: ConvertOptions,
): number {
  if (from !== 'c' && from !== 'f' && from !== 'k') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `convertTemperature: unknown source unit "${String(from)}".`,
      { details: { from } },
    );
  }
  if (to !== 'c' && to !== 'f' && to !== 'k') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `convertTemperature: unknown target unit "${String(to)}".`,
      { details: { to } },
    );
  }
  const c = finiteNumber(value, 'temperature');
  const precision = resolvePrecision(options, 'convertTemperature');
  // Absolute zero is the one physical floor every scale shares.
  if (from === 'k' && c < 0) {
    throw new ToolkitError(
      'INVALID_INPUT',
      'convertTemperature: Kelvin below absolute zero is not physical.',
      {
        details: { value: c },
      },
    );
  }
  if (from === 'c' && c < -273.15) {
    throw new ToolkitError(
      'INVALID_INPUT',
      'convertTemperature: Celsius below absolute zero is not physical.',
      {
        details: { value: c },
      },
    );
  }
  if (from === 'f' && c < -459.67) {
    throw new ToolkitError(
      'INVALID_INPUT',
      'convertTemperature: Fahrenheit below absolute zero is not physical.',
      {
        details: { value: c },
      },
    );
  }
  if (from === to) return precision >= 0 ? roundTo(c, precision) : c;
  const celsius = from === 'c' ? c : from === 'f' ? ((c - 32) * 5) / 9 : c - 273.15;
  let out: number;
  if (to === 'c') out = celsius;
  else if (to === 'f') out = (celsius * 9) / 5 + 32;
  else out = celsius + 273.15;
  return precision >= 0 ? roundTo(out, precision) : out;
}
