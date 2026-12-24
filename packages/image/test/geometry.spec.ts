import { describe, expect, it } from 'vitest';
import {
  computeCrop,
  computeResize,
  fitCropToRatio,
  planTransform,
  validateDimension,
  validateSize,
} from '../src/geometry.js';

const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    return (err as { code?: string }).code ?? 'NO_CODE';
  }
  return 'NO_THROW';
};

describe('validateDimension / validateSize', () => {
  it('accepts positive safe integers and returns them unchanged', () => {
    expect(validateDimension(1, 'w')).toBe(1);
    expect(validateDimension(Number.MAX_SAFE_INTEGER, 'w')).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('rejects zero, negatives, fractions, NaN, Infinity and non-numbers', () => {
    for (const bad of [0, -1, 1.5, NaN, Infinity, -Infinity, '5', null, undefined, {}]) {
      expect(codeOf(() => validateDimension(bad, 'w'))).toBe('INVALID_INPUT');
    }
  });

  it('validateSize enforces the pixel ceiling as PIXEL_LIMIT_EXCEEDED', () => {
    expect(validateSize({ width: 100, height: 100 }, 'size', 10_000)).toEqual({
      width: 100,
      height: 100,
    });
    expect(codeOf(() => validateSize({ width: 100, height: 101 }, 'size', 10_000))).toBe(
      'PIXEL_LIMIT_EXCEEDED',
    );
    expect(codeOf(() => validateSize({ width: 0, height: 5 }, 'size'))).toBe('INVALID_INPUT');
  });
});

describe('planTransform', () => {
  it('90/270 swap the axes; 0/180 keep them', () => {
    expect(planTransform({ width: 100, height: 50 }, { rotate: 90 })).toEqual({
      width: 50,
      height: 100,
    });
    expect(planTransform({ width: 100, height: 50 }, { rotate: 270 })).toEqual({
      width: 50,
      height: 100,
    });
    expect(planTransform({ width: 100, height: 50 }, { rotate: 180 })).toEqual({
      width: 100,
      height: 50,
    });
    expect(planTransform({ width: 100, height: 50 })).toEqual({ width: 100, height: 50 });
  });

  it('flips never change dimensions', () => {
    expect(planTransform({ width: 100, height: 50 }, { flipH: true, flipV: true })).toEqual({
      width: 100,
      height: 50,
    });
  });

  it('rejects non-quarter rotations and invalid sizes', () => {
    expect(codeOf(() => planTransform({ width: 10, height: 10 }, { rotate: 45 as 90 }))).toBe(
      'INVALID_INPUT',
    );
    expect(codeOf(() => planTransform({ width: -1, height: 10 }))).toBe('INVALID_INPUT');
  });

  it('respects maxPixels override above 40 MP', () => {
    expect(
      planTransform({ width: 7000, height: 7000 }, { rotate: 90 }, { maxPixels: 50_000_000 }),
    ).toEqual({ width: 7000, height: 7000 });
    expect(fitCropToRatio({ width: 7000, height: 7000 }, 1, { maxPixels: 50_000_000 })).toEqual({
      x: 0,
      y: 0,
      width: 7000,
      height: 7000,
    });
    expect(
      computeResize(
        { width: 7000, height: 7000 },
        { width: 100, height: 100, mode: 'fit' },
        { maxPixels: 50_000_000 },
      ),
    ).toEqual({ width: 100, height: 100 });
  });
});

describe('fitCropToRatio — centred fit', () => {
  it('takes the full width when the derived height fits', () => {
    expect(fitCropToRatio({ width: 100, height: 100 }, 2)).toEqual({
      x: 0,
      y: 25,
      width: 100,
      height: 50,
    });
  });

  it('takes the full height when the derived width would overflow', () => {
    expect(fitCropToRatio({ width: 100, height: 20 }, 1)).toEqual({
      x: 40,
      y: 0,
      width: 20,
      height: 20,
    });
  });

  it('an exact-ratio source crops nothing', () => {
    expect(fitCropToRatio({ width: 100, height: 50 }, 2)).toEqual({
      x: 0,
      y: 0,
      width: 100,
      height: 50,
    });
  });

  it('coordinates are centred fractions (drawImage takes floats)', () => {
    // 101×99 at ratio 0.5: the derived height (202) overflows, so the crop
    // takes the full height and centres the 49.5-wide result horizontally.
    const rect = fitCropToRatio({ width: 101, height: 99 }, 0.5);
    expect(rect).toEqual({ x: 25.75, y: 0, width: 49.5, height: 99 });
  });

  it('a fractional crop feeds computeCrop, which rounds the OUTPUT', () => {
    const rect = fitCropToRatio({ width: 101, height: 99 }, 0.5);
    const out = computeCrop({ width: 101, height: 99 }, rect);
    expect(out).toMatchObject({ width: 50, height: 99 });
    expect(out.crop).toEqual(rect);
  });

  it('rejects non-positive or non-finite ratios and bad sources', () => {
    for (const bad of [0, -1, NaN, Infinity]) {
      expect(codeOf(() => fitCropToRatio({ width: 10, height: 10 }, bad))).toBe('INVALID_INPUT');
    }
    expect(codeOf(() => fitCropToRatio({ width: 0, height: 10 }, 1))).toBe('INVALID_INPUT');
  });
});

describe('computeCrop', () => {
  it('defaults the output size to the rounded crop', () => {
    const out = computeCrop({ width: 100, height: 100 }, { x: 0, y: 0, width: 10.4, height: 5.6 });
    expect(out).toEqual({
      crop: { x: 0, y: 0, width: 10.4, height: 5.6 },
      width: 10,
      height: 6,
    });
  });

  it('honours an explicit output size', () => {
    const out = computeCrop(
      { width: 100, height: 100 },
      { x: 0, y: 0, width: 10, height: 10 },
      { width: 64, height: 64 },
    );
    expect(out.width).toBe(64);
    expect(out.height).toBe(64);
  });

  it('a crop outside the source is INVALID_INPUT — no clamping, no silent shift', () => {
    expect(
      codeOf(() => computeCrop({ width: 10, height: 10 }, { x: 5, y: 0, width: 10, height: 1 })),
    ).toBe('INVALID_INPUT');
    expect(
      codeOf(() => computeCrop({ width: 10, height: 10 }, { x: 0, y: 9.5, width: 1, height: 1 })),
    ).toBe('INVALID_INPUT');
  });

  it('negative or non-finite crop origins are INVALID_INPUT', () => {
    expect(
      codeOf(() => computeCrop({ width: 10, height: 10 }, { x: -1, y: 0, width: 1, height: 1 })),
    ).toBe('INVALID_INPUT');
    expect(
      codeOf(() => computeCrop({ width: 10, height: 10 }, { x: NaN, y: 0, width: 1, height: 1 })),
    ).toBe('INVALID_INPUT');
  });

  it('zero output dimensions are INVALID_INPUT; the ceiling is PIXEL_LIMIT_EXCEEDED', () => {
    expect(
      codeOf(() => computeCrop({ width: 10, height: 10 }, { x: 0, y: 0, width: 0, height: 1 })),
    ).toBe('INVALID_INPUT');
    expect(
      codeOf(() =>
        computeCrop(
          { width: 100, height: 100 },
          { x: 0, y: 0, width: 50, height: 50 },
          { maxPixels: 100 },
        ),
      ),
    ).toBe('PIXEL_LIMIT_EXCEEDED');
  });
});

describe('computeResize', () => {
  const source = { width: 100, height: 50 };

  it('fit: one target dimension derives the other from the aspect', () => {
    expect(computeResize(source, { width: 50 })).toEqual({ width: 50, height: 25 });
    expect(computeResize(source, { height: 25 })).toEqual({ width: 50, height: 25 });
  });

  it('fit with both dimensions contains: scale = min', () => {
    expect(computeResize(source, { width: 200, height: 10 })).toEqual({ width: 20, height: 10 });
  });

  it('cover with both dimensions covers: scale = max', () => {
    expect(computeResize(source, { width: 200, height: 10, mode: 'cover' })).toEqual({
      width: 200,
      height: 100,
    });
  });

  it('exact honours both dimensions as given (stretch)', () => {
    expect(computeResize(source, { width: 30, height: 40, mode: 'exact' })).toEqual({
      width: 30,
      height: 40,
    });
    expect(codeOf(() => computeResize(source, { width: 30, mode: 'exact' }))).toBe('INVALID_INPUT');
  });

  it('output is never below 1×1', () => {
    expect(computeResize({ width: 1000, height: 1000 }, { width: 1 })).toEqual({
      width: 1,
      height: 1,
    });
  });

  it('no target dimension, unknown mode, bad dimensions are INVALID_INPUT', () => {
    expect(codeOf(() => computeResize(source, {}))).toBe('INVALID_INPUT');
    expect(codeOf(() => computeResize(source, { width: 10, mode: 'blur' as 'fit' }))).toBe(
      'INVALID_INPUT',
    );
    expect(codeOf(() => computeResize(source, { width: 0 }))).toBe('INVALID_INPUT');
  });

  it('a too-large output is PIXEL_LIMIT_EXCEEDED before any allocation', () => {
    expect(
      codeOf(() =>
        computeResize({ width: 100, height: 100 }, { width: 10_000 }, { maxPixels: 1_000 }),
      ),
    ).toBe('PIXEL_LIMIT_EXCEEDED');
    expect(codeOf(() => computeResize({ width: 0, height: 0 }, { width: 10 }))).toBe(
      'INVALID_INPUT',
    );
  });
});
