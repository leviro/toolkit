export type { RemoveTashkeelOptions, TextScript } from './arabic.js';
export {
  arabicLetterRatio,
  detectScript,
  normalizeArabic,
  normalizeDigits,
  normalizeForMatching,
  removeTashkeel,
  tokenize,
} from './arabic.js';
export type { CaseMode, ConvertCaseOptions } from './convert-case.js';
export { CASE_MODES, convertCase } from './convert-case.js';
export type { CssOptions } from './css.js';
export { beautifyCss, minifyCss } from './css.js';
export type { DecodeBufferOptions } from './decode.js';
export {
  decodeBuffer,
  decodeHtmlEntities,
  decodeText,
  detectCharset,
  repairMojibake,
  stripHtml,
} from './decode.js';
export type { DiffLinesOptions, DiffRow, DiffRowType } from './diff.js';
export { diffLines } from './diff.js';
export type { FancyStyle, FancyTextOptions } from './fancy.js';
export { FANCY_STYLES, fancyText } from './fancy.js';
export type { FindReplaceOptions, FindReplaceResult } from './find-replace.js';
export { findReplace } from './find-replace.js';
export type { FrancoOptions } from './franco.js';
export { arabicToFranco, francoToArabic } from './franco.js';
// --- 0.2.0 root-entry operations ---
export type { LegacyLimitOptions, LimitsInput, TextLimits } from './limits.js';
export {
  DEFAULT_TEXT_LIMITS,
  enforceOutputChars,
  enforceTextChars,
  requireString,
  resolveTextLimits,
} from './limits.js';
export type { LineCase, LineSort, NumberLinesOptions, TransformLinesOptions } from './lines.js';
export { transformLines } from './lines.js';
export type {
  MarkdownToWhatsappOptions,
  MarkdownWhatsappMode,
  MarkdownWhatsappTableStyle,
} from './markdown-whatsapp.js';
export {
  DEFAULT_MAX_CHARS,
  enforceCharLimit,
  markdownToWhatsapp,
} from './markdown-whatsapp.js';
export type { MorseOptions } from './morse.js';
export { morseDecode, morseEncode } from './morse.js';
export type { SeoMetaInput, SeoMetaOptions } from './seo.js';
export { buildSeoMetaTags } from './seo.js';
export type { SlugifyOptions } from './slugify.js';
export { slugify } from './slugify.js';
export type { SqlOptions } from './sql.js';
export { formatSql, minifySql } from './sql.js';
export type { CountTextStatsOptions, TextStats } from './stats.js';
export { countTextStats, DEFAULT_READING_WPM } from './stats.js';
export type { DecodeUnicodeEscapesOptions } from './unicode.js';
export { countUnicodeEscapes, decodeUnicodeEscapes, hasUnicodeEscapes } from './unicode.js';
