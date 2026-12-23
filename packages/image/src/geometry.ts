/**
 * Pure image geometry: resize fitting, crop math, and transform plans.
 *
 * Derived from the arithmetic inside Toolbay's `ImageResizer.tsx` (the
 * `fitRatio` centred-crop fit, the rotate/flip canvas transforms, and the
 * rounded output sizing), with the React/canvas plumbing stripped: every
 * function here is UI-agnostic math over plain sizes, so the same numbers
 * drive the `/browser` Canvas2D adapter, the `/node-sharp` adapter, or a
 * server script.
 *
 * Validation is typed and total: dimensions must be positive safe integers
 * (`INVALID_INPUT` otherwise — a `0` or `NaN` width is a bug in the caller,
 * not a silent no-op), and every produced size is checked against a pixel
 * ceiling (`PIXEL_LIMIT_EXCEEDED`) so a "resize to 100000×100000" request is
 * rejected before any adapter allocates for it.
 */
import { ToolkitError } from '@leviro/toolkit-core';
import { DEFAULT_MAX_PIXELS, resolvePositiveInt } from './limits.js';

export interface Size {
  width: number;
  height: number;
}

export interface Rect extends Size {
  x: number;
  y: number;
}

/**
 * `fit` (contain): scale down until the whole image fits the target box.
 * `cover`: scale until the target box is fully covered (the overflow is
 * cropped by the caller). `exact`: honour both dimensions as given (stretch).
 */
export type ResizeMode = 'fit' | 'cover' | 'exact';

export interface ResizeTarget {
  width?: number;
  height?: number;
  /** Default `'fit'`. */
  mode?: ResizeMode;
}

export interface GeometryOptions {
  /** Output pixel ceiling (default 40 MP). */
  maxPixels?: number;
}

/** Rotate clockwise in quarter turns; flips mirror without rotating. */
export interface TransformPlan {
  rotate?: 0 | 90 | 180 | 270;
  flipH?: boolean;
  flipV?: boolean;
}

function invalid(message: string, details?: Record<string, unknown>): ToolkitError {
  return new ToolkitError('INVALID_INPUT', message, details ? { details } : undefined);
}

/** Validate one dimension: positive safe integer. Returns it unchanged. */
export function validateDimension(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw invalid(`${name} must be a positive safe integer, got ${String(value)}.`, {
      [name]: value,
    });
  }
  return value;
}

/** Validate a fractional-but-positive crop dimension (source coordinates). */
function validateCropDimension(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw invalid(`${name} must be a positive finite number, got ${String(value)}.`, {
      [name]: value,
    });
  }
  return value;
}

/** Validate a whole size and check its pixel count against the ceiling. */
export function validateSize(size: Size, name: string, maxPixels = DEFAULT_MAX_PIXELS): Size {
  const width = validateDimension(size?.width, `${name}.width`);
  const height = validateDimension(size?.height, `${name}.height`);
  if (width * height > maxPixels) {
    throw new ToolkitError(
      'PIXEL_LIMIT_EXCEEDED',
      `${name} is ${String(width)}×${String(height)} (${String(width * height)} pixels), above the limit of ${String(maxPixels)}.`,
      { details: { width, height, pixels: width * height, maxPixels } },
    );
  }
  return { width, height };
}

/**
 * Resulting dimensions after applying a rotate/flip plan.
 *
 * Rotation swaps the axes (90°/270°) or keeps them (0°/180°); flips never
 * change dimensions. Order within the plan is irrelevant for the SIZE this
 * returns (the `/browser` adapter bakes rotate → flipH → flipV on the canvas,
 * matching Toolbay's `applyTransform`).
 */
export function planTransform(size: Size, plan?: TransformPlan): Size {
  validateSize(size, 'size');
  const rotate = plan?.rotate ?? 0;
  if (![0, 90, 180, 270].includes(rotate)) {
    throw invalid(`rotate must be 0, 90, 180 or 270, got ${String(rotate)}.`, { rotate });
  }
  const swaps = rotate === 90 || rotate === 270;
  return {
    width: swaps ? size.height : size.width,
    height: swaps ? size.width : size.height,
  };
}

/**
 * The largest centred crop of `source` at the given aspect ratio — Toolbay's
 * `fitRatio` verbatim: take the full width, and if the derived height overflows
 * the source, take the full height instead; centre whatever remains.
 *
 * Returned coordinates are fractional (drawImage takes floats); round the
 * OUTPUT size, not the crop, exactly like the Toolbay resizer does.
 */
export function fitCropToRatio(source: Size, ratio: number): Rect {
  validateSize(source, 'source');
  if (typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio <= 0) {
    throw invalid(`ratio must be a positive finite number, got ${String(ratio)}.`, { ratio });
  }
  let w = source.width;
  let h = w / ratio;
  if (h > source.height) {
    h = source.height;
    w = h * ratio;
  }
  return { x: (source.width - w) / 2, y: (source.height - h) / 2, width: w, height: h };
}

export interface CropResult {
  /** Validated crop rectangle in source coordinates. */
  crop: Rect;
  /** Output size (explicit target when given, else the rounded crop). */
  width: number;
  height: number;
}

export interface CropOptions extends GeometryOptions {
  /** Explicit output size; defaults to the rounded crop dimensions. */
  width?: number;
  height?: number;
}

/**
 * Validate a crop rectangle against its source and resolve the output size.
 *
 * The rectangle must sit inside the source (no clamping, no silent shifts —
 * a crop the UI computed from stale coordinates is a caller bug worth an
 * error). Output defaults to `round(crop)` like the Toolbay resizer's
 * `canvas.width = Math.round(tw)`.
 */
export function computeCrop(source: Size, crop: Rect, options?: CropOptions): CropResult {
  validateSize(source, 'source');
  for (const key of ['x', 'y'] as const) {
    const v = crop?.[key];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
      throw invalid(`crop.${key} must be a finite number ≥ 0, got ${String(v)}.`, { [key]: v });
    }
  }
  // Crop dimensions are SOURCE-COORDINATE measurements, and `fitCropToRatio`
  // deliberately returns fractional ones (drawImage takes floats) — so they
  // must be finite and positive, but NOT necessarily integers. The resolved
  // output size below is what has to be a whole pixel.
  const w = validateCropDimension(crop?.width, 'crop.width');
  const h = validateCropDimension(crop?.height, 'crop.height');
  if (crop.x + w > source.width || crop.y + h > source.height) {
    throw invalid(
      `crop (${String(crop.x)},${String(crop.y)} ${String(w)}×${String(h)}) falls outside the ${String(source.width)}×${String(source.height)} source.`,
      { crop, source },
    );
  }
  const maxPixels = resolvePositiveInt(options?.maxPixels, DEFAULT_MAX_PIXELS, 'maxPixels');
  const width =
    options?.width !== undefined ? validateDimension(options.width, 'width') : Math.round(w);
  const height =
    options?.height !== undefined ? validateDimension(options.height, 'height') : Math.round(h);
  if (width < 1 || height < 1) {
    throw invalid('output dimensions must be at least 1×1.');
  }
  if (width * height > maxPixels) {
    throw new ToolkitError(
      'PIXEL_LIMIT_EXCEEDED',
      `Crop output ${String(width)}×${String(height)} exceeds the pixel limit of ${String(maxPixels)}.`,
      { details: { width, height, pixels: width * height, maxPixels } },
    );
  }
  return { crop: { x: crop.x, y: crop.y, width: w, height: h }, width, height };
}

/**
 * Resize a source size to a target box.
 *
 * - `'fit'` (default): contain — `scale = min(bw/sw, bh/sh)`.
 * - `'cover'`: `scale = max(bw/sw, bh/sh)` (the caller crops the overflow).
 * - `'exact'`: both dimensions required, returned as-is (stretch).
 *
 * One target dimension derives the other from the source aspect (Toolbay's
 * linked width/height inputs). Output is rounded, never below 1×1, and
 * checked against the pixel ceiling.
 */
export function computeResize(source: Size, target: ResizeTarget, options?: GeometryOptions): Size {
  validateSize(source, 'source');
  const mode = target?.mode ?? 'fit';
  if (!['fit', 'cover', 'exact'].includes(mode)) {
    throw invalid(`mode must be 'fit', 'cover' or 'exact', got ${String(String(mode))}.`, { mode });
  }
  const maxPixels = resolvePositiveInt(options?.maxPixels, DEFAULT_MAX_PIXELS, 'maxPixels');

  if (mode === 'exact') {
    const width = validateDimension(target?.width, 'target.width');
    const height = validateDimension(target?.height, 'target.height');
    if (width * height > maxPixels) {
      throw new ToolkitError(
        'PIXEL_LIMIT_EXCEEDED',
        `Resize target ${String(width)}×${String(height)} exceeds the pixel limit of ${String(maxPixels)}.`,
        { details: { width, height, pixels: width * height, maxPixels } },
      );
    }
    return { width, height };
  }

  const hasW = target?.width !== undefined;
  const hasH = target?.height !== undefined;
  if (!hasW && !hasH) {
    throw invalid('at least one of target.width / target.height is required.');
  }
  const tw = hasW ? validateDimension(target.width, 'target.width') : undefined;
  const th = hasH ? validateDimension(target.height, 'target.height') : undefined;

  // Scale from whichever dimensions are given; a single dimension scales by
  // that axis alone (the aspect fills in the rest).
  let scale: number;
  if (tw !== undefined && th !== undefined) {
    const sw = tw / source.width;
    const sh = th / source.height;
    scale = mode === 'cover' ? Math.max(sw, sh) : Math.min(sw, sh);
  } else if (tw !== undefined) {
    scale = tw / source.width;
  } else {
    scale = th! / source.height;
  }
  if (!Number.isFinite(scale) || scale <= 0) {
    throw invalid(`computed scale is not usable (${String(scale)}).`);
  }
  const width = Math.max(1, Math.round(source.width * scale));
  const height = Math.max(1, Math.round(source.height * scale));
  if (width * height > maxPixels) {
    throw new ToolkitError(
      'PIXEL_LIMIT_EXCEEDED',
      `Resize output ${String(width)}×${String(height)} exceeds the pixel limit of ${String(maxPixels)}.`,
      { details: { width, height, pixels: width * height, maxPixels } },
    );
  }
  return { width, height };
}
