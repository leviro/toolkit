/**
 * @leviro/toolkit-documents — safe XLSX parsing, typed XLSX generation, and
 * Unicode/Arabic-capable PDF text generation.
 *
 * Extracted from Leviro Toolbay (free-tool support modules: the safe
 * spreadsheet parser and the PDF font-selection pipeline) under the owner
 * relicensing authorization recorded in PROVENANCE.md. Deviations from the
 * Toolbay implementation (no bundled fonts, fflate instead of ExcelJS, CSV
 * owned by toolkit-data) are documented in the README and FINAL-STATUS.
 *
 * Subpath entries keep the heavy engines out of a light bundle:
 *   @leviro/toolkit-documents          — everything (root entry)
 *   @leviro/toolkit-documents/xlsx     — parseXlsx, buildXlsx (+ fflate closure)
 *   @leviro/toolkit-documents/pdf-text — generatePdfText (+ pdf-lib closure)
 *   @leviro/toolkit-documents/manifest — static ToolDescriptor[] catalog
 */

export { DEFAULT_DOCUMENT_LIMITS } from './limits.js';
export {
  documentNeedsUnicodeFont,
  type GeneratePdfTextOptions,
  generatePdfText,
  needsUnicodeFont,
  type PdfTextBlock,
} from './pdf-text.js';
export {
  type BuildXlsxOptions,
  buildXlsx,
  type DocumentLimits,
  type LimitsInput,
  type ParsedSheet,
  type ParseXlsxOptions,
  parseXlsx,
  resolveLimits,
} from './xlsx.js';
