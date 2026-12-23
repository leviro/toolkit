/**
 * GPA calculator — Toolbay's GpaCalculator: credit-weighted mean of grade
 * points. Two conventions are offered because schools differ and guessing
 * wrong misreports a transcript: a 4.0 scale and a 5.0 scale (the Gulf
 * standard, which is why the tool exists in an Arabic-first product).
 * Grades are labels; the caller maps them, and an unknown grade is a typed
 * error, never a silent 0.
 */
import { ToolkitError } from '@leviro/toolkit-core';
import { inRange, roundTo } from './number.js';

export type GpaScale = '4.0' | '5.0';

export interface CourseGrade {
  /** Grade label as printed ('A', 'B+', '97', …). */
  grade: string;
  /** Credit hours. Positive. */
  credits: unknown;
}

export interface GpaOptions {
  scale?: GpaScale;
  /** Decimal places. Default 2. */
  precision?: number;
}

export interface GpaResult {
  gpa: number;
  scale: GpaScale;
  totalCredits: number;
  /** Per-course point values, for the receipt. */
  points: Array<{ grade: string; credits: number; points: number }>;
}

/**
 * Standard US 4.0 letter scale (Toolbay's table). A single '+' step above
 * the letter, no '+'/'−' below C — the common convention, stated so the
 * caller can see exactly what was assumed.
 */
const SCALE_4: Record<string, number> = {
  A: 4.0,
  'A-': 3.7,
  'B+': 3.3,
  B: 3.0,
  'B-': 2.7,
  'C+': 2.3,
  C: 2.0,
  'C-': 1.7,
  'D+': 1.3,
  D: 1.0,
  F: 0,
};

/**
 * Egyptian/Gulf 5.0 scale: A=5 … F below 60% = fail. Values are the
 * conventional band midpoints used by the Toolbay tool.
 */
const SCALE_5: Record<string, number> = {
  'A+': 5.0,
  A: 5.0,
  'B+': 4.75,
  B: 4.5,
  'C+': 3.75,
  C: 3.5,
  'D+': 2.75,
  D: 2.5,
  F: 0,
};

function normalizeGrade(grade: string): string {
  return grade.trim().toUpperCase();
}

/**
 * Credit-weighted GPA. `courses` must be non-empty and every grade must
 * exist on the chosen scale — an unmapped grade is `INVALID_INPUT` naming
 * the grade, because a silent zero would understate someone's transcript.
 */
export function calculateGpa(courses: readonly CourseGrade[], options: GpaOptions = {}): GpaResult {
  if (!Array.isArray(courses) || courses.length === 0) {
    throw new ToolkitError('INVALID_INPUT', 'calculateGpa: at least one course is required.');
  }
  if (courses.length > 100) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `calculateGpa: at most 100 courses, got ${String(courses.length)}.`,
    );
  }
  const scale = options.scale ?? '4.0';
  if (scale !== '4.0' && scale !== '5.0') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `calculateGpa: scale must be '4.0' or '5.0', got ${String(scale)}.`,
    );
  }
  const precision = options.precision ?? 2;
  if (!Number.isInteger(precision) || precision < 0 || precision > 6) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `precision must be an integer in [0, 6], got ${String(precision)}.`,
    );
  }

  const table = scale === '4.0' ? SCALE_4 : SCALE_5;
  const points: GpaResult['points'] = [];
  let weighted = 0;
  let credits = 0;
  for (const [i, course] of courses.entries()) {
    const label = normalizeGrade(String(course?.grade ?? ''));
    const point = Object.hasOwn(table, label) ? (table[label] as number) : undefined;
    if (point === undefined) {
      throw new ToolkitError(
        'INVALID_INPUT',
        `calculateGpa: grade "${String(course?.grade)}" (course ${String(i)}) is not on the ${scale} scale.`,
        { details: { index: i, grade: course?.grade, scale } },
      );
    }
    const cr = inRange(course?.credits, `courses[${String(i)}].credits`, 0.5, 30);
    weighted += point * cr;
    credits += cr;
    points.push({ grade: label, credits: cr, points: point });
  }

  return {
    gpa: roundTo(weighted / credits, precision),
    scale,
    totalCredits: roundTo(credits, 2),
    points,
  };
}
