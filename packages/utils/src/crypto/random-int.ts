/**
 * Random integers: secureInt rejection sampling, count cap of 1000, and a
 * "too many unique values" guard. The `while (pool.size <
 * n)` loop is bounded — with `n <= span` it terminates with
 * probability 1, but a library must not bet the event loop on probability, so
 * an attempt budget raises `LIMIT_EXCEEDED` instead of spinning.
 */

import { ToolkitError } from '@leviro/toolkit-core';
import { assertOptionsObject } from '../options.js';
import { secureInt } from './random.js';

export const MAX_RANDOM_COUNT = 1000;

export interface RandomIntOptions {
  /** How many integers to produce. Integer in [1, 1000]. Default 1. */
  count?: number;
  /** Draw without repeats. Requires count <= (max - min + 1). */
  unique?: boolean;
}

export interface RandomIntRange {
  min: number;
  max: number;
  count: number;
}

function resolveRange(min: number, max: number, options: RandomIntOptions): RandomIntRange {
  if (
    typeof min !== 'number' ||
    typeof max !== 'number' ||
    Number.isNaN(min) ||
    Number.isNaN(max)
  ) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `randomInt: bounds must be numbers, got [${String(min)}, ${String(max)}].`,
    );
  }
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max)) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `randomInt: bounds must be safe integers, got [${String(min)}, ${String(max)}].`,
    );
  }
  if (min > max) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `randomInt: min (${String(min)}) must be <= max (${String(max)}).`,
    );
  }
  const count = options.count ?? 1;
  if (!Number.isInteger(count) || count < 1 || count > MAX_RANDOM_COUNT) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `randomInt: count must be an integer in [1, ${String(MAX_RANDOM_COUNT)}], got ${String(count)}.`,
    );
  }
  if (options.unique && count > max - min + 1) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `randomInt: cannot draw ${String(count)} unique values from a span of ${String(max - min + 1)}.`,
      { details: { count, span: max - min + 1 } },
    );
  }
  return { min, max, count };
}

/**
 * `count` unbiased CSPRNG integers in [min, max] inclusive. Returns a single
 * number when `count` is 1, an array otherwise — mirroring the tool's
 * single-result and bulk-result UI modes.
 */
export function randomInt(
  min: number,
  max: number,
  options?: RandomIntOptions & { count?: 1 },
): number;
export function randomInt(min: number, max: number, options?: RandomIntOptions): number | number[];
export function randomInt(min: number, max: number, options?: RandomIntOptions): number | number[] {
  assertOptionsObject(options, 'randomInt');
  const opts = options ?? {};
  const { min: lo, max: hi, count } = resolveRange(min, max, opts);

  if (opts.unique) {
    const pool = new Set<number>();
    // Attempt budget: rejection per draw, so expected attempts stay tiny
    // while the pool fills, but a pathological schedule (or a span barely
    // larger than count, where the tail is long) terminates instead of
    // hanging the caller. 64*count + 1000 attempts is already absurd slack.
    const budget = 64 * count + 1000;
    let attempts = 0;
    while (pool.size < count) {
      if (++attempts > budget) {
        throw new ToolkitError(
          'LIMIT_EXCEEDED',
          'randomInt: unique draw exceeded its attempt budget (span too tight for unique sampling).',
          { details: { attempts, budget, min: lo, max: hi, count } },
        );
      }
      pool.add(secureInt(lo, hi));
    }
    const uniqueOut = [...pool];
    return count === 1 ? (uniqueOut[0] as number) : uniqueOut;
  }

  const out: number[] = [];
  for (let i = 0; i < count; i++) out.push(secureInt(lo, hi));
  return count === 1 ? (out[0] as number) : out;
}
