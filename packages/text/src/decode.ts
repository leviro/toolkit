/**
 * Web/scraped text decoding helpers: HTML entity decoding, mojibake repair,
 * charset detection & buffer decoding, and linear-time HTML-to-plain-text
 * extraction. Browser + Node safe (zero `Buffer`, zero dependencies beyond
 * `@leviro/toolkit-core`).
 */
import { ToolkitError } from '@leviro/toolkit-core';
import {
  enforceOutputChars,
  enforceTextChars,
  formatInvalidValue,
  type LegacyLimitOptions,
  type LimitsInput,
  requireOptionsObject,
  requireString,
  resolveLegacyLimits,
  resolveTextLimits,
} from './limits.js';
import { decodeJsEscapesRaw } from './unicode.js';

const NAMED_ENTITIES: ReadonlyMap<string, string> = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['nbsp', ' '],
  ['hellip', '…'],
  ['mdash', '—'],
  ['ndash', '–'],
  ['laquo', '«'],
  ['raquo', '»'],
  ['ldquo', '“'],
  ['rdquo', '”'],
  ['lsquo', '‘'],
  ['rsquo', '’'],
  ['middot', '·'],
  ['bull', '•'],
  ['copy', '©'],
  ['reg', '®'],
  ['trade', '™'],
  ['deg', '°'],
  ['euro', '€'],
  ['pound', '£'],
  ['times', '×'],
  ['divide', '÷'],
]);

// Plain spaces, tabs, non-breaking spaces, zero-width characters, and bidi
// marks — collapsed to a single space by `decodeText` and `stripHtml`.
const NOISE_SPACE = /[ \t\u00a0\u200b-\u200f\u202a-\u202e\ufeff]+/g;

// Tell-tale pair when UTF-8 bytes were decoded as latin1: a lead byte
// (0xC2-0xDF) followed by a continuation byte that landed in the latin1
// supplement or the cp1252 punctuation block.
const MOJIBAKE_HINT =
  /[\u00c2-\u00df][\u0080-\u00bf\u2013\u2014\u2018-\u201e\u2020-\u2022\u2026\u2030\u2039\u203a\u20ac\u2122\u0152\u0153\u0160\u0161\u0178\u017d\u017e\u0192\u02c6\u02dc]/;

// `ignoreBOM: true` preserves leading U+FEFF bytes to match Node's `Buffer.toString('utf8')`.
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true });

function decodeHtmlEntitiesRaw(text: string): string {
  if (!text.includes('&')) return text;
  return text
    .replace(/&#x([0-9a-f]+);/gi, (match, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isInteger(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    })
    .replace(/&#(\d+);/g, (match, dec: string) => {
      const code = Number(dec);
      return Number.isInteger(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    })
    .replace(/&([a-z]+);/gi, (match, name: string) => {
      const value = NAMED_ENTITIES.get(name.toLowerCase());
      return value === undefined ? match : value;
    });
}

/** Decode numeric (`&#1575;`, `&#x627;`) and common named (`&quot;`, `&nbsp;`, ...) HTML entities. */
export function decodeHtmlEntities(text: string, options?: LegacyLimitOptions): string {
  requireString(text, 'text');
  const limits = resolveLegacyLimits(options, 'decodeHtmlEntities');
  enforceTextChars(text, limits, 'decodeHtmlEntities input');
  const out = decodeHtmlEntitiesRaw(text);
  enforceOutputChars(out.length, limits, 'decodeHtmlEntities output');
  return out;
}

function textScore(text: string): number {
  let score = 0;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    // Arabic block, ASCII letters/digits, and plain punctuation are "good".
    if (code >= 0x0600 && code <= 0x06ff) score += 2;
    else if (code < 0x80) score += 1;
    // The latin1 supplement is what mojibake is made of.
    else if (code >= 0x80 && code <= 0xff) score -= 2;
  }
  return score;
}

function repairMojibakeRaw(text: string): string {
  if (!MOJIBAKE_HINT.test(text)) return text;
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    bytes[i] = text.charCodeAt(i) & 0xff;
  }
  const repaired = UTF8_DECODER.decode(bytes);
  if (repaired.includes('\ufffd')) return text;
  return textScore(repaired) > textScore(text) ? repaired : text;
}

/** Recover UTF-8 text that was previously mis-decoded as Latin-1. */
export function repairMojibake(text: string, options?: LegacyLimitOptions): string {
  requireString(text, 'text');
  const limits = resolveLegacyLimits(options, 'repairMojibake');
  enforceTextChars(text, limits, 'repairMojibake input');
  const out = repairMojibakeRaw(text);
  enforceOutputChars(out.length, limits, 'repairMojibake output');
  return out;
}

/**
 * Full text-decoding pipeline: JS/JSON escapes -> HTML entities -> mojibake
 * repair -> collapse whitespace/zero-width/bidi noise -> trim.
 */
export function decodeText(text: string, options?: LegacyLimitOptions): string {
  requireString(text, 'text');
  const limits = resolveLegacyLimits(options, 'decodeText');
  enforceTextChars(text, limits, 'decodeText input');
  let out = decodeJsEscapesRaw(text);
  out = decodeHtmlEntitiesRaw(out);
  out = repairMojibakeRaw(out);
  out = out.replace(NOISE_SPACE, ' ').trim();
  enforceOutputChars(out.length, limits, 'decodeText output');
  return out;
}

const CHARSET_ATTR = /charset=["']?([\w-]+)/i;

function detectCharsetRaw(contentType?: string | null, headSample?: string | null): string {
  if (contentType) {
    const fromHeader = CHARSET_ATTR.exec(contentType);
    if (fromHeader) return fromHeader[1]!.toLowerCase();
  }

  if (headSample) {
    // Linear single pass over `<meta ...>` tags so unclosed `<meta ` walls
    // cannot backtrack quadratically.
    const lower = headSample.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
    let at = 0;
    while (at < lower.length) {
      const start = lower.indexOf('<meta', at);
      if (start === -1) break;
      const bodyStart = start + 5;
      const end = lower.indexOf('>', bodyStart);
      const sliceEnd = end === -1 ? headSample.length : end;
      // Require at least one char between `<meta` and `charset=` (matches `<meta[^>]+charset=`).
      if (sliceEnd > bodyStart + 1) {
        const match = CHARSET_ATTR.exec(headSample.slice(bodyStart + 1, sliceEnd));
        if (match) return match[1]!.toLowerCase();
      }
      if (end === -1) break;
      at = end + 1;
    }
  }
  return 'utf-8';
}

/** Detect a charset name from an HTTP `Content-Type` header and/or an HTML `<meta>` head sample. */
export function detectCharset(
  contentType?: string | null,
  headSample?: string | null,
  options?: LegacyLimitOptions,
): string {
  if (contentType !== undefined && contentType !== null) {
    requireString(contentType, 'contentType');
  }
  if (headSample !== undefined && headSample !== null) {
    requireString(headSample, 'headSample');
  }
  const limits = resolveLegacyLimits(options, 'detectCharset');
  if (contentType) enforceTextChars(contentType, limits, 'detectCharset contentType');
  if (headSample) enforceTextChars(headSample, limits, 'detectCharset headSample');
  return detectCharsetRaw(contentType, headSample);
}

export interface DecodeBufferOptions {
  /** Reject buffers larger than this before decoding. Defaults to `limits.maxInputChars` (5 MB). */
  maxBytes?: number;
  limits?: LimitsInput;
}

function toBytesSync(input: Uint8Array | ArrayBuffer | ArrayBufferView): Uint8Array {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  throw new ToolkitError(
    'INVALID_INPUT',
    'decodeBuffer: input must be a Uint8Array, ArrayBuffer, or ArrayBufferView.',
    { details: { type: typeof input } },
  );
}

/**
 * Decode raw bytes using the charset declared in `contentType` or in an HTML
 * `<meta charset>` tag within the first 2 KB. Unknown charsets fall back to UTF-8.
 */
export function decodeBuffer(
  input: Uint8Array | ArrayBuffer | ArrayBufferView,
  contentType?: string | null,
  options?: DecodeBufferOptions,
): string {
  const bytes = toBytesSync(input);
  if (contentType !== undefined && contentType !== null) {
    requireString(contentType, 'contentType');
  }
  requireOptionsObject(options, 'decodeBuffer');
  const limits = resolveTextLimits(options?.limits);
  let maxBytes = limits.maxInputChars;
  if (options?.maxBytes !== undefined) {
    const mb = options.maxBytes;
    if (typeof mb !== 'number' || !Number.isSafeInteger(mb) || mb <= 0) {
      throw new ToolkitError(
        'INVALID_INPUT',
        `maxBytes must be a positive safe integer, got ${formatInvalidValue(mb)}.`,
        { details: { maxBytes: mb } },
      );
    }
    maxBytes = options.limits?.maxInputChars !== undefined ? Math.min(maxBytes, mb) : mb;
  }
  if (bytes.byteLength > maxBytes) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `decodeBuffer input of ${bytes.byteLength} bytes exceeds the limit of ${maxBytes} bytes.`,
      { details: { bytes: bytes.byteLength, maxBytes } },
    );
  }
  if (contentType) enforceTextChars(contentType, limits, 'decodeBuffer contentType');

  // Sniff the first 2 KB as latin1 to find a `<meta charset>` without committing
  // to an encoding yet.
  const sniffLen = Math.min(bytes.byteLength, 2048);
  let sample = '';
  for (let i = 0; i < sniffLen; i++) {
    sample += String.fromCharCode(bytes[i]!);
  }
  let charset = detectCharsetRaw(contentType, sample);
  if (charset === 'utf8') charset = 'utf-8';

  let out: string;
  if (charset === 'utf-8' || charset === 'us-ascii' || charset === 'ascii') {
    out = UTF8_DECODER.decode(bytes);
  } else {
    try {
      out = new TextDecoder(charset).decode(bytes);
    } catch {
      out = UTF8_DECODER.decode(bytes);
    }
  }
  enforceOutputChars(out.length, limits, 'decodeBuffer output');
  return out;
}

// Elements whose content is code or styling, never page text.
const HIDDEN_ELEMENTS = new Set(['script', 'style', 'noscript']);
// Closing tags that end a line of text.
const LINE_ENDS = new Set(['p', 'div', 'li', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'br']);
const TAG_NAME = /^(\/?)([a-z][^\s/]*)/;

/** Where the closing tag of a hidden element starts, or -1 when it has none. */
function closingTag(lower: string, name: string, from: number): number {
  const marker = `</${name}`;
  for (let at = lower.indexOf(marker, from); at !== -1; at = lower.indexOf(marker, at + 1)) {
    const next = lower[at + marker.length];
    if (next === undefined || next === '/' || next === '>' || /\s/.test(next)) return at;
  }
  return -1;
}

/**
 * Convert HTML to readable plain text in a single linear forward pass.
 *
 * Drops `<script>`, `<style>`, `<noscript>`, and HTML comments (an unclosed
 * hidden element or comment hides the rest of the page, as in a browser).
 * Converts block closing tags and `<br>` to newlines, decodes HTML entities,
 * collapses whitespace/zero-width/bidi noise, and collapses 3+ newlines to 2.
 */
export function stripHtml(html: string, options?: LegacyLimitOptions): string {
  requireString(html, 'html');
  const limits = resolveLegacyLimits(options, 'stripHtml');
  enforceTextChars(html, limits, 'stripHtml input');
  if (!html) return '';

  // Lowercasing ASCII letters only keeps every index equal to the original's.
  const lower = html.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
  const parts: string[] = [];
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf('<', at);
    if (open === -1) {
      parts.push(html.slice(at));
      break;
    }
    parts.push(html.slice(at, open));
    if (lower.startsWith('<!--', open)) {
      const close = lower.indexOf('-->', open + 4);
      parts.push(' ');
      at = close === -1 ? html.length : close + 3;
      continue;
    }
    const end = html.indexOf('>', open + 1);
    if (end === -1) {
      // No tag can close after this point, so the rest is text.
      parts.push(html.slice(open));
      break;
    }
    at = end + 1;
    const inner = lower.slice(open + 1, end);
    if (!inner) {
      parts.push('<>');
      continue;
    }
    const [, slash, name] = TAG_NAME.exec(inner) ?? [];
    if (name && !slash && HIDDEN_ELEMENTS.has(name)) {
      const close = closingTag(lower, name, at);
      parts.push(' ');
      if (close === -1) break;
      const closeEnd = html.indexOf('>', close);
      at = closeEnd === -1 ? html.length : closeEnd + 1;
      continue;
    }
    if (name && slash && LINE_ENDS.has(name) && inner.length === name.length + 1) parts.push('\n');
    else if (!slash && name === 'br' && /^br\s*\/?$/.test(inner)) parts.push('\n');
    else parts.push(' ');
  }

  const out = decodeHtmlEntitiesRaw(parts.join(''))
    .replace(NOISE_SPACE, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  enforceOutputChars(out.length, limits, 'stripHtml output');
  return out;
}
