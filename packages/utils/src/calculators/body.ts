/**
 * Body calculators — BMI and TDEE. The formulas are the published ones;
 * this file adds typed validation, honest range limits (a BMI of
 * 999 is a typo, not a measurement), and the disclaimer these numbers
 * carry: they are population estimates, not medical advice.
 */
import { ToolkitError } from '@leviro/toolkit-core';
import { assertOptionsObject } from '../options.js';
import { inRange, roundTo } from './number.js';

export type BmiCategory = 'underweight' | 'normal' | 'overweight' | 'obese';

export interface BmiResult {
  bmi: number;
  category: BmiCategory;
  /** Healthy weight range for the caller's height, in kg. */
  healthyWeightKg: { min: number; max: number };
}

export interface BmiOptions {
  /** Decimal places for the reported BMI. Default 1. */
  precision?: number;
}

/**
 * BMI = kg / m². Metric input, with an imperial
 * convenience: `imperial: true` reads weight in pounds and height in inches.
 * WHO categories: <18.5 / 18.5–25 / 25–30 / ≥30.
 */
export function calculateBmi(
  weightKg: unknown,
  heightCm: unknown,
  options: BmiOptions & { imperial?: boolean } = {},
): BmiResult {
  assertOptionsObject(options, 'calculateBmi');
  const weight = inRange(weightKg, options.imperial ? 'weight (lb)' : 'weightKg', 1, 1000);
  const height = inRange(heightCm, options.imperial ? 'height (in)' : 'heightCm', 20, 300);
  const precision = options.precision ?? 1;
  if (!Number.isInteger(precision) || precision < 0 || precision > 6) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `precision must be an integer in [0, 6], got ${String(precision)}.`,
    );
  }

  const kg = options.imperial ? weight * 0.453_592_37 : weight;
  const m = options.imperial ? height * 0.0254 : height / 100;
  const bmi = kg / (m * m);
  const category: BmiCategory =
    bmi < 18.5 ? 'underweight' : bmi < 25 ? 'normal' : bmi < 30 ? 'overweight' : 'obese';
  return {
    bmi: roundTo(bmi, precision),
    category,
    healthyWeightKg: {
      min: roundTo(18.5 * m * m, 1),
      max: roundTo(25 * m * m, 1),
    },
  };
}

export type TdeeActivity = 'sedentary' | 'light' | 'moderate' | 'active' | 'very-active';

export interface TdeeResult {
  bmr: number;
  tdee: number;
  /** Per-activity-level daily energy, kcal. */
  byActivity: Record<TdeeActivity, number>;
}

export interface TdeeOptions {
  sex: 'male' | 'female';
  ageYears: unknown;
  weightKg: unknown;
  heightCm: unknown;
  /** Which level to report as `tdee`. Default 'sedentary'… honestly: the
   *  Mifflin-St Jeor BMR times the level's factor. */
  activity?: TdeeActivity;
  /** Decimal places. Default 0 (kcal are whole numbers in practice). */
  precision?: number;
}

/** Mifflin-St Jeor BMR (the current standard; Harris-Benedict, common
 *  elsewhere, overestimates by ~5% on average — a deliberate choice). */
const ACTIVITY_FACTORS: Record<TdeeActivity, number> = {
  sedentary: 1.2,
  light: 1.375,
  moderate: 1.55,
  active: 1.725,
  'very-active': 1.9,
};

export const TDEE_ACTIVITY_LEVELS: readonly TdeeActivity[] = [
  'sedentary',
  'light',
  'moderate',
  'active',
  'very-active',
];

/**
 * BMR via Mifflin-St Jeor, TDEE via the standard activity multipliers.
 * NOT medical advice; population averages with wide individual error.
 */
export function calculateTdee(options: TdeeOptions): TdeeResult {
  assertOptionsObject(options, 'calculateTdee', true);
  const { sex, activity = 'sedentary' } = options;
  if (sex !== 'male' && sex !== 'female') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `calculateTdee: sex must be 'male' or 'female', got ${String(sex)}.`,
    );
  }
  if (!TDEE_ACTIVITY_LEVELS.includes(activity)) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `calculateTdee: unknown activity level ${String(activity)}.`,
    );
  }
  const age = inRange(options.ageYears, 'ageYears', 10, 120);
  const weight = inRange(options.weightKg, 'weightKg', 20, 500);
  const height = inRange(options.heightCm, 'heightCm', 90, 260);
  const precision = options.precision ?? 0;
  if (!Number.isInteger(precision) || precision < 0 || precision > 4) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `precision must be an integer in [0, 4], got ${String(precision)}.`,
    );
  }

  const bmr = 10 * weight + 6.25 * height - 5 * age + (sex === 'male' ? 5 : -161);
  const byActivity = {} as Record<TdeeActivity, number>;
  for (const level of TDEE_ACTIVITY_LEVELS) {
    byActivity[level] = roundTo(bmr * ACTIVITY_FACTORS[level], precision);
  }
  return { bmr: roundTo(bmr, precision), tdee: byActivity[activity], byActivity };
}
