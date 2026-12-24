/**
 * Hijri (Umm al-Qura) ↔ Gregorian conversion: the `Intl` umalqura formatter
 * and the estimate-and-search `fromHijri`. Typed validation, a real
 * failure mode when the search does not converge (`LIMIT_EXCEEDED` instead of
 * silently returning the last guess), and the ICU-version caveat documented
 * in the README.
 *
 * ICU sensitivity (documented): Umm al-Qura dates come from the runtime's ICU
 * calendar data. Different ICU versions can disagree by ±1 day around month
 * boundaries; that is inherent to `Intl`, not a bug in this wrapper. The
 * known-date table in `test/dates.spec.ts` pins the behaviour of the ICU
 * bundled with the tested Node builds.
 */

import { ToolkitError } from '@leviro/toolkit-core';
import { assertOptionsObject } from '../options.js';

export interface HijriDate {
  year: number;
  month: number;
  day: number;
}

/** Search cap for the reverse conversion. */
const SEARCH_CAP = 2000;

function umalquraFormatter(): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat('en-u-ca-islamic-umalqura-nu-latn', {
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      timeZone: 'UTC',
    });
  } catch {
    throw new ToolkitError(
      'RUNTIME_UNSUPPORTED',
      'gregorianToHijri: this runtime has no islamic-umalqura calendar in its Intl data (needs full-ICU).',
    );
  }
}

/** Gregorian Date (UTC) → Hijri parts. */
export function gregorianToHijri(date: Date | string): HijriDate {
  let d: Date;
  if (date instanceof Date) {
    d = date;
  } else if (typeof date === 'string' && date.trim() !== '') {
    d = new Date(date);
  } else {
    throw new ToolkitError('INVALID_INPUT', `gregorianToHijri: invalid date ${String(date)}.`);
  }
  if (Number.isNaN(d.getTime())) {
    throw new ToolkitError('INVALID_INPUT', `gregorianToHijri: invalid date ${String(date)}.`);
  }
  const fmt = umalquraFormatter();
  const p: Record<string, number> = {};
  for (const part of fmt.formatToParts(d)) {
    if (part.type === 'year' || part.type === 'month' || part.type === 'day') {
      // umalqura years may render with an AH suffix or a leading minus sign for pre-Hijri dates.
      const match = /-?\d+/.exec(part.value);
      if (match) {
        const n = Number(match[0]);
        if (!Number.isNaN(n)) p[part.type] = n === 0 ? 0 : n;
      }
    }
  }
  if (typeof p.year !== 'number' || typeof p.month !== 'number' || typeof p.day !== 'number') {
    throw new ToolkitError(
      'PROCESSING_FAILED',
      'gregorianToHijri: Intl returned no umalqura date parts.',
    );
  }
  return { year: p.year, month: p.month, day: p.day };
}

/**
 * Hijri parts → Gregorian Date (UTC midnight). Estimate-and-search:
 * start from `hy * 0.970229 + 621.5643`, then step day by day toward a match.
 * Non-convergence is `LIMIT_EXCEEDED`, never a silent wrong answer.
 */
export function hijriToGregorian(hijri: HijriDate): Date {
  assertOptionsObject(hijri, 'hijriToGregorian', true);
  const { year: hy, month: hm, day: hd } = hijri;
  if (!Number.isInteger(hy) || hy < 1 || hy > 2000) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `hijriToGregorian: year must be an integer in [1, 2000], got ${String(hy)}.`,
    );
  }
  if (!Number.isInteger(hm) || hm < 1 || hm > 12) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `hijriToGregorian: month must be an integer in [1, 12], got ${String(hm)}.`,
    );
  }
  if (!Number.isInteger(hd) || hd < 1 || hd > 30) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `hijriToGregorian: day must be an integer in [1, 30], got ${String(hd)}.`,
    );
  }

  const approxGregYear = Math.floor(hy * 0.970229 + 621.5643);
  let guess = Date.UTC(approxGregYear, 0, 1);
  for (let i = 0; i < SEARCH_CAP; i++) {
    const h = gregorianToHijri(new Date(guess));
    const cmp = h.year - hy || h.month - hm || h.day - hd;
    if (cmp === 0) return new Date(guess);
    guess += (cmp < 0 ? 1 : -1) * 86400000;
  }
  throw new ToolkitError(
    'LIMIT_EXCEEDED',
    `hijriToGregorian: no match for ${String(hy)}-${String(hm)}-${String(hd)} within ${String(SEARCH_CAP)} search steps (ICU data may be inconsistent).`,
    { details: { hijri } },
  );
}
