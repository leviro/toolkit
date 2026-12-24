/**
 * Money calculators — VAT, tip, discount, percentage, savings goal and
 * zakat. The arithmetic is the point (one formula, no UI state); what this
 * file guarantees is typed validation, no silent rounding of money (all
 * results are rounded to 2 decimals at the END, never mid-chain), and the
 * zakat rule: metal prices are CALLER-PROVIDED.
 * Nothing here fetches a price, caches one, or pretends to know the market.
 */
import { ToolkitError } from '@leviro/toolkit-core';
import { finiteNumber, inRange, roundTo } from './number.js';

/** Money is never negative in these tools; caps keep typos out. */
const MONEY_MAX = 1e15;

export interface VatOptions {
  /** VAT rate in percent. Default 15 (Saudi Arabia). */
  ratePercent?: unknown;
  /** Direction of the computation. Default 'add' (net → gross). */
  mode?: 'add' | 'remove';
}

export interface VatResult {
  input: number;
  output: number;
  /** The tax amount itself (output − input for 'add'). */
  vat: number;
  ratePercent: number;
}

/**
 * VAT add/remove. 'add' treats the input as net; 'remove' extracts the tax
 * from a gross amount. One formula pair, no rounding until the result.
 */
export function calculateVat(amount: unknown, options: VatOptions = {}): VatResult {
  const value = inRange(amount, 'amount', 0, MONEY_MAX);
  const rate = inRange(options.ratePercent ?? 15, 'ratePercent', 0, 100);
  const mode = options.mode ?? 'add';
  if (mode !== 'add' && mode !== 'remove') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `calculateVat: mode must be 'add' or 'remove', got ${String(mode)}.`,
    );
  }
  if (mode === 'add') {
    const vat = (value * rate) / 100;
    return {
      input: roundTo(value, 2),
      output: roundTo(value + vat, 2),
      vat: roundTo(vat, 2),
      ratePercent: rate,
    };
  }
  const vat = (value * rate) / (100 + rate);
  return {
    input: roundTo(value, 2),
    output: roundTo(value - vat, 2),
    vat: roundTo(vat, 2),
    ratePercent: rate,
  };
}

export interface TipOptions {
  /** Tip percent. Default 15. */
  percent?: unknown;
  /** How many ways the tip splits. Default 1. */
  split?: unknown;
}

export interface TipResult {
  tip: number;
  total: number;
  perPerson: number;
  split: number;
}

/** Tip on a bill, optionally split. */
export function calculateTip(bill: unknown, options: TipOptions = {}): TipResult {
  const value = inRange(bill, 'bill', 0, MONEY_MAX);
  const percent = inRange(options?.percent ?? 15, 'percent', 0, 200);
  const split = inRange(options?.split ?? 1, 'split', 1, 1000);
  if (!Number.isInteger(split)) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `split: must be an integer in [1, 1000], got ${String(split)}.`,
    );
  }
  const tip = (value * percent) / 100;
  const total = value + tip;
  return {
    tip: roundTo(tip, 2),
    total: roundTo(total, 2),
    perPerson: roundTo(total / split, 2),
    split,
  };
}

export interface DiscountResult {
  original: number;
  discount: number;
  final: number;
  percent: number;
}

/** Percent off a price. */
export function calculateDiscount(price: unknown, percentOff: unknown): DiscountResult {
  const value = inRange(price, 'price', 0, MONEY_MAX);
  const percent = inRange(percentOff, 'percentOff', 0, 100);
  const discount = (value * percent) / 100;
  return {
    original: roundTo(value, 2),
    discount: roundTo(discount, 2),
    final: roundTo(value - discount, 2),
    percent,
  };
}

/**
 * Percentage in its three classic questions:
 * - `x is what % of y`        → percentageOf(x, y)
 * - `what is x% of y`         → percentOf(x, y) — same function, different reading
 * - `change from x to y in %` → percentChange(x, y)
 * One function covers the first two (they are the same arithmetic); the
 * change form is separate because its sign and zero-base are different.
 */
export function percentageOf(part: unknown, whole: unknown): number {
  const p = finiteNumber(part, 'part');
  const w = finiteNumber(whole, 'whole');
  if (w === 0) {
    throw new ToolkitError(
      'INVALID_INPUT',
      'percentageOf: whole cannot be zero (division by zero).',
    );
  }
  return roundTo((p / w) * 100, 4);
}

export function percentChange(from: unknown, to: unknown): number {
  const a = finiteNumber(from, 'from');
  const b = finiteNumber(to, 'to');
  if (a === 0) {
    throw new ToolkitError('INVALID_INPUT', 'percentChange: cannot compute a change from zero.');
  }
  return roundTo(((b - a) / Math.abs(a)) * 100, 4);
}

export interface SavingsResult {
  /** Total needed at the goal. */
  target: number;
  /** Monthly contribution needed (0 when the horizon is covered already). */
  monthlyNeeded: number;
  /** Months to reach the target at the given monthly saving. */
  monthsNeeded: number | null;
  alreadyReached: boolean;
}

/**
 * Savings goal maths: given a target, current savings, monthly contribution
 * and an annual return percent, answer BOTH directions — how long until the
 * goal, and what to contribute to hit it in a given number of months.
 * Returns compound monthly growth; `annualReturnPercent: 0` is plain saving.
 */
export function calculateSavings(options: {
  target: unknown;
  current?: unknown;
  monthly?: unknown;
  annualReturnPercent?: unknown;
  horizonMonths?: unknown;
}): SavingsResult {
  if (!options || typeof options !== 'object') {
    throw new ToolkitError('INVALID_INPUT', 'calculateSavings: expected an options object.');
  }
  const target = inRange(options.target, 'target', 0, MONEY_MAX);
  const current = inRange(options.current ?? 0, 'current', 0, MONEY_MAX);
  const monthly = inRange(options.monthly ?? 0, 'monthly', 0, MONEY_MAX);
  const annualReturn = inRange(options.annualReturnPercent ?? 0, 'annualReturnPercent', 0, 100);
  const horizon =
    options.horizonMonths === undefined
      ? undefined
      : inRange(options.horizonMonths, 'horizonMonths', 1, 1200);
  if (horizon !== undefined && !Number.isInteger(horizon)) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `horizonMonths: must be an integer in [1, 1200], got ${String(horizon)}.`,
    );
  }

  const r = annualReturn / 100 / 12; // monthly rate

  if (current >= target) {
    return { target: roundTo(target, 2), monthlyNeeded: 0, monthsNeeded: 0, alreadyReached: true };
  }

  if (horizon !== undefined) {
    // Solve for the monthly contribution that reaches `target` in `horizon`.
    const growthFactor = r === 0 ? horizon : ((1 + r) ** horizon - 1) / r;
    const startGrowth = r === 0 ? current : current * (1 + r) ** horizon;
    const needed = Math.max(0, (target - startGrowth) / growthFactor);
    return {
      target: roundTo(target, 2),
      monthlyNeeded: roundTo(needed, 2),
      monthsNeeded: horizon,
      alreadyReached: false,
    };
  }

  if (monthly <= 0) {
    // Neither a horizon nor a contribution: the goal is unreachable by
    // saving alone (with r ≥ 0 growth from `current` alone can't help unless
    // it already got there, handled above).
    return {
      target: roundTo(target, 2),
      monthlyNeeded: 0,
      monthsNeeded: null,
      alreadyReached: false,
    };
  }

  // Month-by-month walk, capped at the horizon default (1200 months = 100y).
  const CAP = 1200;
  let v = current;
  for (let i = 1; i <= CAP; i++) {
    v = v * (1 + r) + monthly;
    if (v >= target) {
      return {
        target: roundTo(target, 2),
        monthlyNeeded: roundTo(monthly, 2),
        monthsNeeded: i,
        alreadyReached: false,
      };
    }
  }
  return {
    target: roundTo(target, 2),
    monthlyNeeded: roundTo(monthly, 2),
    monthsNeeded: null,
    alreadyReached: false,
  };
}

export interface ZakatInput {
  /** Cash + bank balances + receivables, in the caller's currency. */
  cash: unknown;
  /** Gold weight in grams. */
  goldGrams?: unknown;
  /** Silver weight in grams. */
  silverGrams?: unknown;
  /** Price of ONE gram of gold (24k) in the caller's currency. Required
   *  when goldGrams > 0 — the toolkit never supplies or caches a price. */
  goldPricePerGram?: unknown;
  /** Price of ONE gram of silver. Required when silverGrams > 0. */
  silverPricePerGram?: unknown;
  /** Debts immediately due, deducted from the total (standard practice). */
  debts?: unknown;
  /** Nisab basis for the threshold. Default 'silver' (the more cautious,
   *  widely-adopted opinion — and the one that gives more zakat). */
  nisabBasis?: 'gold' | 'silver';
}

/** Niṣāb weights (classic fiqh quantities) and the zakat rate. */
export const NISAB_GOLD_GRAMS = 87.48;
export const NISAB_SILVER_GRAMS = 612.32;
export const ZAKAT_RATE_PERCENT = 2.5;

export interface ZakatResult {
  /** Total zakatable value after debt deduction. */
  zakatableValue: number;
  /** The niṣāb threshold that was applied. */
  nisab: number;
  nisabBasis: 'gold' | 'silver';
  /** True when the wealth meets or exceeds the niṣāb. */
  liable: boolean;
  /** 2.5% of the zakatable value when liable, else 0. */
  zakatDue: number;
  /** Caller-supplied metal values, for the receipt. */
  components: { cash: number; gold: number; silver: number; debts: number };
}

/**
 * Zakat al-māl: 2.5% on wealth above the niṣāb, held for a lunar year.
 * Metal prices are CALLER-PROVIDED — a stale or wrong price silently
 * produces a wrong religious obligation, so the tool refuses to guess.
 * This is arithmetic, not a fatwa: the niṣāb basis and debt treatment are
 * schools-of-thought questions; the caller chooses and the result states
 * which choice was made.
 */
export function calculateZakat(input: ZakatInput): ZakatResult {
  if (!input || typeof input !== 'object') {
    throw new ToolkitError('INVALID_INPUT', 'calculateZakat: expected an input object.');
  }
  const cash = inRange(input.cash, 'cash', 0, MONEY_MAX);
  const goldGrams = inRange(input.goldGrams ?? 0, 'goldGrams', 0, 1e7);
  const silverGrams = inRange(input.silverGrams ?? 0, 'silverGrams', 0, 1e7);
  const debts = inRange(input.debts ?? 0, 'debts', 0, MONEY_MAX);
  const basis = input.nisabBasis ?? 'silver';
  if (basis !== 'gold' && basis !== 'silver') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `calculateZakat: nisabBasis must be 'gold' or 'silver', got ${String(basis)}.`,
    );
  }

  // Prices are read whenever the CALLER supplies them — holding no silver
  // today does not make the silver niṣāb unknowable, and a niṣāb basis the
  // caller can price must be priceable. (Holding metal without its price is
  // still refused below.)
  const goldPrice =
    input.goldPricePerGram === undefined
      ? 0
      : inRange(input.goldPricePerGram, 'goldPricePerGram', 0, MONEY_MAX);
  const silverPrice =
    input.silverPricePerGram === undefined
      ? 0
      : inRange(input.silverPricePerGram, 'silverPricePerGram', 0, MONEY_MAX);
  if (goldGrams > 0 && input.goldPricePerGram === undefined) {
    throw new ToolkitError(
      'INVALID_INPUT',
      'calculateZakat: goldPricePerGram is required when gold is held — this toolkit never invents a market price.',
    );
  }
  if (silverGrams > 0 && input.silverPricePerGram === undefined) {
    throw new ToolkitError(
      'INVALID_INPUT',
      'calculateZakat: silverPricePerGram is required when silver is held — this toolkit never invents a market price.',
    );
  }

  const goldValue = goldGrams * goldPrice;
  const silverValue = silverGrams * silverPrice;
  const total = cash + goldValue + silverValue - debts;

  const nisab = basis === 'gold' ? NISAB_GOLD_GRAMS * goldPrice : NISAB_SILVER_GRAMS * silverPrice;
  // A niṣāb computed from a metal the caller holds no price for cannot be
  // evaluated: fall back to the OTHER basis only when that price exists;
  // otherwise the threshold is unknown and reported as 0 with liable=false
  // is WRONG — refuse instead.
  if (nisab <= 0) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `calculateZakat: cannot evaluate the ${basis} niṣāb without a ${basis} price per gram.`,
      { details: { nisabBasis: basis } },
    );
  }

  const liable = total >= nisab && total > 0;
  return {
    zakatableValue: roundTo(Math.max(0, total), 2),
    nisab: roundTo(nisab, 2),
    nisabBasis: basis,
    liable,
    zakatDue: liable ? roundTo((total * ZAKAT_RATE_PERCENT) / 100, 2) : 0,
    components: {
      cash: roundTo(cash, 2),
      gold: roundTo(goldValue, 2),
      silver: roundTo(silverValue, 2),
      debts: roundTo(debts, 2),
    },
  };
}
