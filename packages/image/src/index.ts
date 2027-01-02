/**
 * @leviro/toolkit-image — pure image toolkit.
 *
 * Zero-UI, zero-runtime-dependency (beyond the workspace `@leviro/toolkit-core`)
 * image logic that runs identically in Browser, Node, and workers: bounds-
 * hardened EXIF/GPS parsing, lossless JPEG metadata stripping, social upload
 * presets, resize/crop/transform geometry, and image⇄data-URI conversion.
 *
 * Runtime-specific pixel work is opt-in and lives in subpaths so a browser or
 * SEA/Android build never pulls it in:
 *
 * - `@leviro/toolkit-image/browser` — Canvas2D resize/compress/convert/strip
 *   with a pixel-bomb guard.
 * - `@leviro/toolkit-image/node-sharp` — bounded `sharp` decoding (optional
 *   peer dependency; absent sharp is a typed `ENGINE_MISSING`, never a
 *   crash at import).
 * - `@leviro/toolkit-image/manifest` — machine-readable tool descriptors.
 */
export type { BinaryInput } from '@leviro/toolkit-core';
export { isToolkitError, ToolkitError } from '@leviro/toolkit-core';
export type {
  DataUriDecodeResult,
  DataUriToBytesOptions,
  ImageToDataUriOptions,
} from './datauri.js';
export { dataUriToBytes, imageToDataUri } from './datauri.js';
export {
  allowsSwappedDimensions,
  inspectImageDimensions,
  readExifOrientation,
} from './dimensions.js';
export type { ExifResult, ExifTag, GpsCoordinates, ParseExifOptions } from './exif.js';
export { parseExif } from './exif.js';
export type {
  CropOptions,
  CropResult,
  GeometryOptions,
  Rect,
  ResizeMode,
  ResizeTarget,
  Size,
  TransformPlan,
} from './geometry.js';
export {
  computeCrop,
  computeResize,
  fitCropToRatio,
  planTransform,
  validateDimension,
  validateSize,
} from './geometry.js';
export type {
  ImageFormat,
  ImageFrameInfo,
  ImageInfo,
  ImageMime,
  InspectImageOptions,
} from './inspect.js';
export {
  DEFAULT_MAX_CHUNKS,
  DEFAULT_MAX_FRAME_PARTS,
  DEFAULT_MAX_FRAMES,
  inspectImage,
} from './inspect.js';
export type { JpegStripResult, StripJpegOptions } from './jpeg.js';
export { jpegForPdf, stripJpegMetadata } from './jpeg.js';
export {
  assertPixelBudget,
  DEFAULT_MAX_INPUT_BYTES,
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_MAX_PIXELS,
  MAX_IFD_ENTRIES,
  resolvePositiveInt,
} from './limits.js';
export type { SocialPreset } from './presets.js';
export { findSocialPreset, presetRatio, SOCIAL_PRESETS } from './presets.js';
