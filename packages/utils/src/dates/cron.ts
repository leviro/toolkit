/**
 * Cron next-run helper — pure TypeScript, 5-field expressions.
 *
 * Field order matches the classic crontab: `minute hour day-of-month month
 * day-of-week`. Supported syntax per field: `*`, lists (`1,15`), ranges
 * (`9-17`), steps (star-slash-N, e.g. every fifth minute), and combinations.
 * Day-of-week
 * accepts 0–7 with 7 normalised to 0 (Sunday), and `?` is treated as `*`
 * (Quartz habit). `L`, `W`, `#` and named months/days are NOT supported —
 * they fail as `INVALID_INPUT` rather than being silently misread.
 *
 * The search is bounded: `nextRun` walks minute by minute from `from` (UTC,
 * matching cron's own timezone-less semantics) and gives up after
 * `SEARCH_CAP` minutes (~4 years, enough to pass every real expression —
 * Feb-30-style never-fires expressions exhaust the cap and raise
 * `LIMIT_EXCEEDED` instead of returning a plausible wrong answer).
 */

import { ToolkitError } from '@leviro/toolkit-core';
import { assertOptionsObject } from '../options.js';

export interface CronNextRunOptions {
  /**
   * Search cap in minutes. Default ~4 years (2_103_840). An expression that
   * never fires (e.g. `0 0 30 2 *`) exhausts it and raises `LIMIT_EXCEEDED`.
   */
  searchCapMinutes?: number;
}

const FIELD_SPECS: ReadonlyArray<{ name: string; min: number; max: number }> = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day-of-month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12 },
  { name: 'day-of-week', min: 0, max: 7 }, // 7 folds onto 0 below
];

/** Parse one field into the set of matched integers. */
function parseField(field: string, spec: { name: string; min: number; max: number }): Set<number> {
  if (field === '?' && (spec.name === 'day-of-week' || spec.name === 'day-of-month')) {
    return new Set(range(spec.min, spec.name === 'day-of-week' ? 6 : spec.max));
  }
  const out = new Set<number>();
  for (const part of field.split(',')) {
    if (part.length === 0) {
      throw new ToolkitError(
        'INVALID_INPUT',
        `cron: empty list element in "${field}" (${spec.name}).`,
      );
    }
    const slash = part.split('/');
    if (slash.length > 2) {
      throw new ToolkitError(
        'INVALID_INPUT',
        `cron: bad step expression "${part}" in "${field}" (${spec.name}).`,
      );
    }
    const rangePart = slash[0] ?? '';
    const stepPart = slash.length > 1 ? slash[1] : undefined;
    let step = 1;
    if (stepPart !== undefined) {
      if (!/^\d+$/.test(stepPart) || Number(stepPart) < 1) {
        throw new ToolkitError(
          'INVALID_INPUT',
          `cron: bad step "/${stepPart}" in "${field}" (${spec.name}).`,
        );
      }
      step = Number(stepPart);
    }
    let lo: number;
    let hi: number;
    if (rangePart === '*') {
      lo = spec.min;
      hi = spec.name === 'day-of-week' ? 6 : spec.max;
    } else if (rangePart.includes('-')) {
      const bounds = rangePart.split('-');
      if (bounds.length !== 2 || !/^\d+$/.test(bounds[0] ?? '') || !/^\d+$/.test(bounds[1] ?? '')) {
        throw new ToolkitError(
          'INVALID_INPUT',
          `cron: bad range "${rangePart}" in "${field}" (${spec.name}).`,
        );
      }
      lo = Number(bounds[0]);
      hi = Number(bounds[1]);
    } else if (/^\d+$/.test(rangePart)) {
      lo = Number(rangePart);
      // A bare value with a step means "from here to the field max", like
      // standard cron (`0/15` in the minute field = 0,15,30,45).
      hi = stepPart !== undefined ? (spec.name === 'day-of-week' ? 6 : spec.max) : lo;
    } else {
      throw new ToolkitError(
        'INVALID_INPUT',
        `cron: unsupported token "${rangePart}" in "${field}" (${spec.name}) — only *, lists, ranges and steps are supported.`,
      );
    }
    if (lo < spec.min || hi > (spec.name === 'day-of-week' ? 7 : spec.max) || lo > hi) {
      throw new ToolkitError(
        'INVALID_INPUT',
        `cron: value out of range for ${spec.name} ([${String(spec.min)}–${String(spec.name === 'day-of-week' ? 7 : spec.max)}]): "${field}".`,
      );
    }
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

function range(lo: number, hi: number): number[] {
  const out: number[] = [];
  for (let v = lo; v <= hi; v++) out.push(v);
  return out;
}

export interface CompiledCron {
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
}

/** Parse and validate a 5-field cron expression. */
export function parseCron(expression: string): CompiledCron {
  if (typeof expression !== 'string') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `parseCron: expected a string, got ${typeof expression}.`,
    );
  }
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5 || fields.some((f) => f.length === 0)) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `parseCron: expected 5 whitespace-separated fields (minute hour day-of-month month day-of-week), got ${String(fields.length)}.`,
    );
  }
  const [minute, hour, dom, month, dow] = fields as [string, string, string, string, string];
  const minutes = parseField(minute, FIELD_SPECS[0]!);
  const hours = parseField(hour, FIELD_SPECS[1]!);
  const daysOfMonth = parseField(dom, FIELD_SPECS[2]!);
  const months = parseField(month, FIELD_SPECS[3]!);
  const daysOfWeek = parseField(dow, FIELD_SPECS[4]!);
  if (daysOfWeek.has(7)) {
    daysOfWeek.delete(7);
    daysOfWeek.add(0);
  }
  return { minutes, hours, daysOfMonth, months, daysOfWeek };
}

/**
 * The next instant (UTC) strictly after `from` that matches the expression.
 * Bounded search: an expression that can never fire raises `LIMIT_EXCEEDED`.
 */
export function cronNextRun(
  expression: string,
  from: Date = new Date(),
  options: CronNextRunOptions = {},
): Date {
  assertOptionsObject(options, 'cronNextRun');
  const cap = options.searchCapMinutes ?? 2_103_840; // ~4 years of minutes
  if (!Number.isSafeInteger(cap) || cap < 1) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `cronNextRun: searchCapMinutes must be a positive safe integer, got ${String(cap)}.`,
    );
  }
  if (!(from instanceof Date) || Number.isNaN(from.getTime())) {
    throw new ToolkitError('INVALID_INPUT', `cronNextRun: invalid "from" date ${String(from)}.`);
  }
  const cron = parseCron(expression);

  // Walk minute by minute in UTC. The step is one minute because cron's
  // finest grain is one minute; a smarter walk would have to reimplement
  // calendar arithmetic and get DST-adjacent edge cases wrong for no real
  // user-visible gain (4 years of minutes is ~2.1M cheap set lookups worst
  // case, and real expressions hit within days).
  const t = new Date(from.getTime());
  t.setUTCSeconds(0, 0);
  t.setUTCMinutes(t.getUTCMinutes() + 1); // strictly after
  for (let i = 0; i < cap; i++) {
    if (Number.isNaN(t.getTime())) break;
    if (
      cron.minutes.has(t.getUTCMinutes()) &&
      cron.hours.has(t.getUTCHours()) &&
      cron.months.has(t.getUTCMonth() + 1) &&
      // Standard cron semantics: when BOTH day fields are restricted, either
      // matching fires (OR); when one is `*`, only the other constrains (AND).
      cronDayMatches(cron, t)
    ) {
      return t;
    }
    t.setUTCMinutes(t.getUTCMinutes() + 1);
  }
  throw new ToolkitError(
    'LIMIT_EXCEEDED',
    `cronNextRun: "${expression}" has no match within ${String(cap)} minutes of ${from.toISOString()} (does it ever fire?).`,
    { details: { expression, from: from.toISOString(), searchCapMinutes: cap } },
  );
}

function cronDayMatches(cron: CompiledCron, t: Date): boolean {
  const domAll = cron.daysOfMonth.size === 31;
  const dowAll = cron.daysOfWeek.size === 7;
  const domHit = cron.daysOfMonth.has(t.getUTCDate());
  const dowHit = cron.daysOfWeek.has(t.getUTCDay());
  if (domAll && dowAll) return true;
  if (!domAll && !dowAll) return domHit || dowHit; // classic cron OR rule
  return domAll ? dowHit : domHit;
}
