/**
 * Line diff (LCS).
 *
 * The LCS dynamic program: table filled from the
 * bottom-right, tie-break `dp[i+1][j] >= dp[i][j+1]` prefers the
 * REMOVE side on ties, fixed output ordering.
 *
 * HONEST BOUND: this is the O(N×M) textbook LCS table, not Myers. Memory is
 * (n+1)×(m+1) Int32 cells — the DEFAULT cap of 2 000 lines per side is
 * ~16 MB of table plus the input strings. Callers may raise
 * `limits.maxLinesPerSide`, and the cost then grows quadratically by
 * themselves (10 000 per side ≈ 400 MB); that is an explicit, documented
 * trade, never a silent one. Oversized inputs throw `LIMIT_EXCEEDED` with
 * the counts in `details`.
 *
 * Toolkit transformations vs the component: `number[][]` → a flat
 * `Int32Array` (same values — the table only ever holds counts ≤ n+m — but a
 * quarter of the memory and no per-row allocation); line caps; typed errors.
 * Inputs are split on `\n` exactly like the component, so a `\r\n` document
 * keeps its `\r` on each line (parity, not a bug fix — QUIRK, see README).
 */
import { ToolkitError } from '@leviro/toolkit-core';
import {
  enforceOutputChars,
  enforceTextChars,
  type LimitsInput,
  requireOptionsObject,
  requireString,
  resolveTextLimits,
} from './limits.js';

export type DiffRowType = 'same' | 'add' | 'remove';

export interface DiffRow {
  type: DiffRowType;
  text: string;
}

export interface DiffLinesOptions {
  limits?: LimitsInput;
}

function splitSide(
  text: string,
  side: 'left' | 'right',
  limits: ReturnType<typeof resolveTextLimits>,
): string[] {
  enforceTextChars(text, limits, `${side} side`);
  const lines = text.split('\n');
  if (lines.length > limits.maxLinesPerSide) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `diffLines ${side} side has ${lines.length} lines, above the per-side limit of ${limits.maxLinesPerSide}.`,
      {
        details: {
          side,
          lines: lines.length,
          maxLinesPerSide: limits.maxLinesPerSide,
        },
      },
    );
  }
  return lines;
}

/**
 * Diff two texts line by line and return the LCS-ordered edit script:
 * rows of `{ type: 'same' | 'add' | 'remove', text }`.
 */
export function diffLines(left: string, right: string, options?: DiffLinesOptions): DiffRow[] {
  requireString(left, 'left');
  requireString(right, 'right');
  requireOptionsObject(options, 'diffLines');
  const limits = resolveTextLimits(options?.limits);
  const a = splitSide(left, 'left', limits);
  const b = splitSide(right, 'right', limits);

  const n = a.length;
  const m = b.length;
  const width = m + 1;
  const cellCount = (n + 1) * width;
  let dp: Int32Array;
  try {
    dp = new Int32Array(cellCount); // row-major dp[i][j]; row n and column m stay 0
  } catch (cause) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `diffLines LCS table (${cellCount} cells) exceeds available memory.`,
      { cause, details: { leftLines: n, rightLines: m, cells: cellCount } },
    );
  }
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * width + j] =
        a[i] === b[j]
          ? (dp[(i + 1) * width + (j + 1)] ?? 0) + 1
          : Math.max(dp[(i + 1) * width + j] ?? 0, dp[i * width + (j + 1)] ?? 0);
    }
  }

  const out: DiffRow[] = [];
  let outChars = 0;
  const pushRow = (type: DiffRowType, rowText: string) => {
    outChars += rowText.length;
    enforceOutputChars(outChars, limits, 'diffLines output');
    out.push({ type, text: rowText });
  };
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      pushRow('same', a[i] ?? '');
      i++;
      j++;
    } else if ((dp[(i + 1) * width + j] ?? 0) >= (dp[i * width + (j + 1)] ?? 0)) {
      pushRow('remove', a[i] ?? '');
      i++;
    } else {
      pushRow('add', b[j] ?? '');
      j++;
    }
  }
  while (i < n) pushRow('remove', a[i++] ?? '');
  while (j < m) pushRow('add', b[j++] ?? '');
  return out;
}
