/**
 * @leviro/toolkit-pdf — merge, split, organize, inspect, and validated
 * page-range parsing for PDF files.
 *
 * One binary contract for Browser and Node: every input is
 * `Uint8Array | ArrayBuffer | ArrayBufferView | Blob`, every output is
 * `Uint8Array`. Engine: pdf-lib, fully inlined — no native dependencies, no
 * remote services, works offline in a worker or a script.
 */
export type {
  BinaryInput,
  ExecutionOptions,
  ProgressEvent,
} from '@leviro/toolkit-core';
export { isToolkitError, ToolkitError } from '@leviro/toolkit-core';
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
export type { SplitChunksOptions, SplitRangesOptions } from './split.js';
export { splitPdf } from './split.js';
