/**
 * @leviro/toolkit-pdf — merge, split, organize, inspect, validated page-range
 * parsing, and bounded image-to-PDF assembly (`jpegForPdf`,
 * `rasterWithinBudget`, `imagesToPdf`).
 *
 * One binary contract for Browser and Node: every input is
 * `Uint8Array | ArrayBuffer | ArrayBufferView | Blob`, every PDF/JPEG output is
 * `Uint8Array`. Engine: pdf-lib, fully inlined — no native dependencies, no
 * remote services, works offline in a worker or a script.
 *
 * Opt-in subpaths (never loaded by the root entry):
 * - `@leviro/toolkit-pdf/browser-render` — PDF→PNG page rasterization via
 *   optional peer `pdfjs-dist` with a caller-injected canvas.
 * - `@leviro/toolkit-pdf/text-extract` — PDF plain-text extraction via
 *   optional peer `pdfjs-dist`.
 * - `@leviro/toolkit-pdf/manifest` — static `ToolDescriptor[]` catalog.
 */
export type {
  BinaryInput,
  ExecutionOptions,
  ProgressEvent,
} from '@leviro/toolkit-core';
export { isToolkitError, ToolkitError } from '@leviro/toolkit-core';
export type {
  DecodedPdfImage,
  ImagesToPdfOptions,
  PdfImageDecodeContext,
  PdfImageDecoder,
  PdfImageFit,
  PdfPageSizePreset,
} from './images-to-pdf.js';
export { imagesToPdf, PDF_PAGE_PRESETS } from './images-to-pdf.js';
export type { InspectPdfOptions, PdfInspection, PdfMetadata, PdfPageInfo } from './inspect.js';
export { inspectPdf } from './inspect.js';
export type { PdfLimits } from './limits.js';
export { DEFAULT_PDF_LIMITS } from './limits.js';
export type { MergePdfOptions } from './merge.js';
export { mergePdf } from './merge.js';
export type { OrganizePdfOptions, OrganizePlan } from './organize.js';
export { organizePdf } from './organize.js';
export type { PageRangeOptions } from './ranges.js';
export { parsePageRanges } from './ranges.js';
export type {
  InspectedImageHeader,
  JpegForPdfOptions,
  PdfEmbeddableFormat,
  RasterBudget,
  RasterBudgetResult,
  RasterEncodeRequest,
  RasterEngine,
  RasterEngineResult,
  RasterPlan,
  RasterWithinBudgetOptions,
  SniffedImageFormat,
} from './raster.js';
export {
  inspectImageHeader,
  jpegForPdf,
  planRasterWithinBudget,
  rasterWithinBudget,
} from './raster.js';
export type { SplitChunksOptions, SplitManyOptions, SplitRangesOptions } from './split.js';
export { splitPdf, splitPdfMany } from './split.js';
