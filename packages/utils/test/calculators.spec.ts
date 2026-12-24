/**
 * `/calculators` — units, BMI, TDEE, money, GPA, zakat. Every numeric
 * assertion here is hand-computed from the published formula; error paths are
 * the typed codes, and the money paths pin the "round only at the end" rule.
 */

import { isToolkitError } from '@leviro/toolkit-core';
import { describe, expect, it } from 'vitest';
import { calculateBmi, calculateTdee } from '../src/calculators/body.js';
import { calculateGpa } from '../src/calculators/gpa.js';
import {
  calculateDiscount,
  calculateSavings,
  calculateTip,
  calculateVat,
  calculateZakat,
  percentageOf,
  percentChange,
} from '../src/calculators/money.js';
import {
  convertData,
  convertLength,
  convertMass,
  convertTemperature,
  convertTime,
  convertVolume,
} from '../src/calculators/unit.js';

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

describe('calculators — units', () => {
  it('length: 1 km = 0.621371… mi, 1 in = 2.54 cm exactly', () => {
    expect(convertLength(1, 'km', 'mi')).toBeCloseTo(0.6213711922, 8);
    expect(convertLength(1, 'in', 'cm')).toBeCloseTo(2.54, 10);
    expect(convertLength(1000, 'm', 'km')).toBe(1);
  });

  it('mass, volume, data and time tables', () => {
    expect(convertMass(1, 'kg', 'lb')).toBeCloseTo(2.2046226218, 8);
    expect(convertVolume(1, 'l', 'ml')).toBe(1000);
    expect(convertData(1, 'KiB', 'KB')).toBeCloseTo(1.024, 10); // 1024 vs 1000 — the two tables differ
    expect(convertData(1, 'KB', 'KiB')).toBeCloseTo(0.976_562_5, 10);
    expect(convertTime(1, 'h', 'min')).toBe(60);
    expect(convertTime(1, 'week', 'day')).toBe(7);
  });

  it('temperature: exact anchors and absolute-zero guards', () => {
    expect(convertTemperature(0, 'c', 'f')).toBe(32);
    expect(convertTemperature(100, 'c', 'f')).toBe(212);
    expect(convertTemperature(-40, 'c', 'f')).toBe(-40);
    expect(convertTemperature(0, 'c', 'k')).toBeCloseTo(273.15, 10);
    expect(convertTemperature(212, 'f', 'c')).toBeCloseTo(100, 10);
    expectCode(() => convertTemperature(-300, 'c', 'k'), 'INVALID_INPUT');
    expectCode(() => convertTemperature(-1, 'k', 'c'), 'INVALID_INPUT');
    expectCode(() => convertTemperature(-500, 'f', 'c'), 'INVALID_INPUT');
  });

  it('rejects unknown units and non-numeric input', () => {
    expectCode(() => convertLength(1, 'parsec' as never, 'm'), 'INVALID_INPUT');
    expectCode(() => convertLength(1, 'm', 'furlong' as never), 'INVALID_INPUT');
    expectCode(() => convertLength('abc', 'm', 'km'), 'INVALID_INPUT');
    expectCode(() => convertLength(null, 'm', 'km'), 'INVALID_INPUT');
    expectCode(() => convertLength(Number.POSITIVE_INFINITY, 'm', 'km'), 'INVALID_INPUT');
    expectCode(() => convertLength(1, 'm', 'km', { precision: -1 }), 'INVALID_INPUT');
    expectCode(() => convertLength(1, 'constructor' as never, 'm'), 'INVALID_INPUT');
    expectCode(() => convertTemperature(100, 'rankine' as never, 'c'), 'INVALID_INPUT');
    expectCode(() => convertTemperature(100, 'c', 'rankine' as never), 'INVALID_INPUT');
  });

  it('accepts numeric strings and applies precision at the END', () => {
    expect(convertLength('1000', 'm', 'km')).toBe(1);
    expect(convertLength(1, 'km', 'mi', { precision: 3 })).toBe(0.621);
  });
});

describe('calculators — BMI and TDEE', () => {
  it('BMI 70kg / 175cm = 22.9, normal', () => {
    const r = calculateBmi(70, 175);
    expect(r.bmi).toBe(22.9);
    expect(r.category).toBe('normal');
    // healthy range for 1.75 m: 18.5*3.0625=56.7 … 25*3.0625=76.6
    expect(r.healthyWeightKg.min).toBe(56.7);
    expect(r.healthyWeightKg.max).toBe(76.6);
  });

  it('BMI category boundaries', () => {
    expect(calculateBmi(50, 175).category).toBe('underweight'); // 16.3
    expect(calculateBmi(80, 175).category).toBe('overweight'); // 26.1
    expect(calculateBmi(95, 175).category).toBe('obese'); // 31.0
  });

  it('imperial mode converts lb/in before computing', () => {
    // 154 lb = 69.85 kg, 69 in = 1.7526 m → 69.85/3.0716 = 22.74 → 22.7
    const r = calculateBmi(154, 69, { imperial: true });
    expect(r.bmi).toBeCloseTo(22.7, 1);
  });

  it('TDEE: Mifflin-St Jeor for 30y/80kg/180cm male', () => {
    // BMR = 10*80 + 6.25*180 − 5*30 + 5 = 1780; sedentary ×1.2 = 2136
    const r = calculateTdee({ sex: 'male', ageYears: 30, weightKg: 80, heightCm: 180 });
    expect(r.bmr).toBe(1780);
    expect(r.tdee).toBe(2136);
    expect(r.byActivity['very-active']).toBe(3382); // 1780 × 1.9
    const f = calculateTdee({
      sex: 'female',
      ageYears: 30,
      weightKg: 80,
      heightCm: 180,
      activity: 'light',
    });
    // BMR = 800 + 1125 − 150 − 161 = 1614; light ×1.375 = 2219.25 → 2219
    expect(f.bmr).toBe(1614);
    expect(f.tdee).toBe(2219);
  });

  it('rejects out-of-body-plausible ranges and bad enums', () => {
    expectCode(() => calculateBmi(0, 175), 'INVALID_INPUT');
    expectCode(() => calculateBmi(70, 5), 'INVALID_INPUT');
    expectCode(
      () => calculateTdee({ sex: 'other' as never, ageYears: 30, weightKg: 80, heightCm: 180 }),
      'INVALID_INPUT',
    );
    expectCode(
      () =>
        calculateTdee({
          sex: 'male',
          ageYears: 30,
          weightKg: 80,
          heightCm: 180,
          activity: 'extreme' as never,
        }),
      'INVALID_INPUT',
    );
    expectCode(
      () => calculateTdee({ sex: 'male', ageYears: 5, weightKg: 80, heightCm: 180 }),
      'INVALID_INPUT',
    );
  });
});

describe('calculators — money', () => {
  it('VAT add and remove are inverses', () => {
    const add = calculateVat(100, { ratePercent: 15 });
    expect(add.vat).toBe(15);
    expect(add.output).toBe(115);
    const remove = calculateVat(115, { ratePercent: 15, mode: 'remove' });
    expect(remove.output).toBe(100);
    expect(remove.vat).toBe(15);
    // Saudi default rate is 15
    expect(calculateVat(200).ratePercent).toBe(15);
  });

  it('tip with split', () => {
    const r = calculateTip(50, { percent: 15, split: 2 });
    expect(r.tip).toBe(7.5);
    expect(r.total).toBe(57.5);
    expect(r.perPerson).toBe(28.75);
  });

  it('discount', () => {
    const r = calculateDiscount(200, 25);
    expect(r.discount).toBe(50);
    expect(r.final).toBe(150);
    expectCode(() => calculateDiscount(200, 101), 'INVALID_INPUT');
  });

  it('percentage in all three readings', () => {
    expect(percentageOf(25, 200)).toBe(12.5);
    expect(percentChange(100, 150)).toBe(50);
    expect(percentChange(100, 50)).toBe(-50);
    expectCode(() => percentageOf(1, 0), 'INVALID_INPUT');
    expectCode(() => percentChange(0, 5), 'INVALID_INPUT');
    expect(convertLength(1e20, 'm', 'm', { precision: 2 })).toBe(1e20);
    expect(convertLength(1e25, 'm', 'm', { precision: 4 })).toBe(1e25);
    expect(percentageOf(1e20, 1)).toBe(1e20 * 100);
    expect(percentageOf(1e25, 1)).toBe(1e25 * 100);
  });

  it('savings: months-to-goal and contribution-to-horizon', () => {
    const plain = calculateSavings({ target: 12_000, monthly: 1000 });
    expect(plain.monthsNeeded).toBe(12);
    expect(plain.alreadyReached).toBe(false);

    const horizon = calculateSavings({ target: 12_000, horizonMonths: 12 });
    expect(horizon.monthlyNeeded).toBe(1000);

    const done = calculateSavings({ target: 100, current: 150 });
    expect(done.alreadyReached).toBe(true);
    expect(done.monthlyNeeded).toBe(0);

    const hopeless = calculateSavings({ target: 12_000 });
    expect(hopeless.monthsNeeded).toBeNull();

    // compounding shortens the horizon
    const invested = calculateSavings({ target: 12_000, monthly: 900, annualReturnPercent: 6 });
    expect(invested.monthsNeeded).not.toBeNull();
    expect((invested.monthsNeeded as number) < 14).toBe(true);

    // zero monthly contribution still reaches goal via positive compounding on positive balance
    const compoundOnly = calculateSavings({
      target: 12_000,
      current: 10_000,
      monthly: 0,
      annualReturnPercent: 10,
    });
    expect(compoundOnly.monthsNeeded).toBe(22);
    expect(compoundOnly.alreadyReached).toBe(false);
  });

  it('zakat: silver nisab, liability, and the 2.5% due', () => {
    // silver 5 currency/g → nisab = 612.32 × 5 = 3061.60; wealth 4000 → liable.
    const r = calculateZakat({ cash: 4000, silverPricePerGram: 5 });
    expect(r.nisab).toBe(3061.6);
    expect(r.liable).toBe(true);
    expect(r.zakatDue).toBe(100); // 2.5% of 4000
    // below nisab → no zakat
    const poor = calculateZakat({ cash: 100, silverPricePerGram: 5 });
    expect(poor.liable).toBe(false);
    expect(poor.zakatDue).toBe(0);
  });

  it('zakat: debts reduce the base, metals need caller prices', () => {
    const withDebt = calculateZakat({
      cash: 5000,
      silverPricePerGram: 5,
      debts: 2000,
    });
    expect(withDebt.zakatableValue).toBe(3000); // 5000 − 2000, below 3061.60 nisab
    expect(withDebt.liable).toBe(false);

    expectCode(() => calculateZakat({ cash: 5000, goldGrams: 100 }), 'INVALID_INPUT'); // gold held, no price given
    expectCode(() => calculateZakat({ cash: 5000, nisabBasis: 'gold' }), 'INVALID_INPUT'); // gold nisab without a gold price
    const gold = calculateZakat({
      cash: 0,
      goldGrams: 200,
      goldPricePerGram: 300,
      silverPricePerGram: 5,
    });
    expect(gold.components.gold).toBe(60_000);
    expect(gold.liable).toBe(true);
  });

  it('zakat: unknown nisab basis is typed', () => {
    expectCode(
      () => calculateZakat({ cash: 100, silverPricePerGram: 5, nisabBasis: 'bronze' as never }),
      'INVALID_INPUT',
    );
  });

  it('money inputs are capped, never Infinity', () => {
    expectCode(() => calculateVat(Number.POSITIVE_INFINITY), 'INVALID_INPUT');
    expectCode(() => calculateVat(-1), 'INVALID_INPUT');
    expectCode(() => calculateTip('abc'), 'INVALID_INPUT');
    expectCode(() => calculateTip(100, { split: 1.5 }), 'INVALID_INPUT');
    expect(calculateDiscount(1000.005, 100).discount).toBe(1000.01);
    expect(Object.is(percentChange(100, 100), 0)).toBe(true);
    expect(Object.is(calculateDiscount(0.001, 0).discount, 0)).toBe(true);
  });
});

describe('calculators — GPA', () => {
  it('credit-weighted mean on the 4.0 scale', () => {
    const r = calculateGpa([
      { grade: 'A', credits: 3 },
      { grade: 'B', credits: 3 },
    ]);
    expect(r.gpa).toBe(3.5);
    expect(r.totalCredits).toBe(6);
    expect(r.scale).toBe('4.0');
  });

  it('weights by credits, not by course count', () => {
    const r = calculateGpa([
      { grade: 'A', credits: 1 },
      { grade: 'F', credits: 3 },
    ]);
    expect(r.gpa).toBe(1); // (4*1 + 0*3) / 4
  });

  it('the 5.0 scale maps differently', () => {
    const r = calculateGpa([{ grade: 'A', credits: 3 }], { scale: '5.0' });
    expect(r.gpa).toBe(5);
    const b = calculateGpa([{ grade: 'B', credits: 3 }], { scale: '5.0' });
    expect(b.gpa).toBe(4.5);
  });

  it('an unmapped grade is an error naming it, never a silent zero', () => {
    let err: unknown = null;
    try {
      calculateGpa([{ grade: 'E', credits: 3 }]);
    } catch (e) {
      err = e;
    }
    expect(isToolkitError(err)).toBe(true);
    if (isToolkitError(err)) {
      expect(err.code).toBe('INVALID_INPUT');
      expect(String(err.message)).toContain('E');
    }
  });

  it('rejects empty lists, overflow and pollution-shaped grades', () => {
    expectCode(() => calculateGpa([]), 'INVALID_INPUT');
    expectCode(
      () => calculateGpa(Array.from({ length: 101 }, () => ({ grade: 'A', credits: 3 }))),
      'INVALID_INPUT',
    );
    // 'constructor'/'__proto__' must NOT resolve to Object.prototype members.
    expectCode(() => calculateGpa([{ grade: 'constructor', credits: 3 }]), 'INVALID_INPUT');
    expectCode(() => calculateGpa([{ grade: '__proto__', credits: 3 }]), 'INVALID_INPUT');
    expectCode(() => calculateGpa([{ grade: 'A', credits: 0 }]), 'INVALID_INPUT');
    expectCode(() => calculateGpa([{ grade: 'A', credits: 'many' as never }]), 'INVALID_INPUT');
    expectCode(() => calculateGpa([{ grade: 'A', credits: 3 }], null as never), 'INVALID_INPUT');
    expectCode(() => calculateBmi(70, 175, null as never), 'INVALID_INPUT');
    expectCode(() => calculateTdee(null as never), 'INVALID_INPUT');
    expectCode(() => calculateVat(100, null as never), 'INVALID_INPUT');
    expectCode(() => calculateTip(100, null as never), 'INVALID_INPUT');
    expectCode(() => calculateSavings(null as never), 'INVALID_INPUT');
    expectCode(() => calculateZakat(null as never), 'INVALID_INPUT');
    expectCode(() => convertLength(1, 'm', 'km', null as never), 'INVALID_INPUT');
  });
});
