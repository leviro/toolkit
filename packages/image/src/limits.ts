/**
 * Shared budgets for the pure image entry.
 *
 * The numbers mirror the plan's PACKAGE-MATRIX (root entry: 25 MB input) and
 * QUALITY-SECURITY (40 MP decode ceiling). Every one is overridable per call;
 * an invalid override is an error, never "limit disabled" — the same rule
 * core's `enforceMaxBytes` follows after a NaN budget silently turned every
 * limit off.
 */
import { ToolkitError } from '@leviro/toolkit-core';

/** Default cap on a single image file (PACKAGE-MATRIX: 25 MB input). */
export const DEFAULT_MAX_INPUT_BYTES = 25_000_000;

/** Default cap on encoded image output bytes (matches input cap: 25 MB). */
export const DEFAULT_MAX_OUTPUT_BYTES = 25_000_000;

/**
 * Default decode ceiling: ~40 megapixels. Comfortably above any real
 * photograph or scan (a 300 dpi A4 is ~8.7 MP), far below what exhausts
 * memory when decoded to RGBA (~160 MB at 40 MP). Lower it for mobile.
 */
export const DEFAULT_MAX_PIXELS = 40_000_000;

/**
 * EXIF IFD entry cap. The TIFF spec allows at most 256 entries per IFD; a
 * crafted file declaring 65,535 would otherwise walk 786 KB of "entries"
 * before the bounds checks stop it. The cap makes the rejection explicit.
 */
export const MAX_IFD_ENTRIES = 256;

/** Validate a caller-supplied budget: positive safe integer or the default. */
export function resolvePositiveInt(
  value: number | undefined,
  fallback: number,
  name: string,
): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `${name} must be a positive safe integer, got ${String(value)}.`,
      { details: { [name]: value } },
    );
  }
  return value;
}

/** Validate a decoded/declared pixel count against the ceiling. */
export function assertPixelBudget(
  width: number,
  height: number,
  maxPixels: number = DEFAULT_MAX_PIXELS,
): void {
  // Validate first: a NaN or negative width would make `width * height`
  // NaN, and `NaN > maxPixels` is false — the check would pass silently.
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `assertPixelBudget expects positive safe integers, got ${String(width)}×${String(height)}.`,
      { details: { width, height } },
    );
  }
  // Use division before multiplying so huge safe integers cannot lose
  // precision or overflow in downstream arithmetic.
  if (width > maxPixels || height > maxPixels || width > Math.floor(maxPixels / height)) {
    const pixels = width * height;
    throw new ToolkitError(
      'PIXEL_LIMIT_EXCEEDED',
      `Image declares ${width}×${height} (${pixels} pixels), above the limit of ${maxPixels}.`,
      { details: { width, height, pixels, maxPixels } },
    );
  }
}
