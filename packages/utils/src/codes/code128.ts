/**
 * Code 128 (subset B) encoder + SVG renderer.
 *
 * `encodeCode128B` and `moduleCount` are pure, zero-dependency encoding.
 * `code128ToSvg` is a pure SVG string builder (rasterizing is adapter
 * territory and stays out), with every interpolated value
 * XML-escaped so a crafted color/size can never break out of an attribute.
 *
 * `encodeCode128B` keeps the port's `null` contract for out-of-range input —
 * the SVG wrapper converts that to a typed error. PNG rasterization is
 * deliberately absent: that needs Canvas/sharp and belongs to an adapter.
 */

import { ToolkitError } from '@leviro/toolkit-core';
import { assertOptionsObject } from '../options.js';

// Pattern per code value (0–106): six module widths, bar/space alternating.
// Index 103 = Start A, 104 = Start B, 105 = Start C, 106 = Stop.
const PATTERNS = [
  '212222',
  '222122',
  '222221',
  '121223',
  '121322',
  '131222',
  '122213',
  '122312',
  '132212',
  '221213',
  '221312',
  '231212',
  '112232',
  '122132',
  '122231',
  '113222',
  '123122',
  '123221',
  '223211',
  '221132',
  '221231',
  '213212',
  '223112',
  '312131',
  '311222',
  '321122',
  '321221',
  '312212',
  '322112',
  '322211',
  '212123',
  '212321',
  '232121',
  '111323',
  '131123',
  '131321',
  '112313',
  '132113',
  '132311',
  '211313',
  '231113',
  '231311',
  '112133',
  '112331',
  '132131',
  '113123',
  '113321',
  '133121',
  '313121',
  '211331',
  '231131',
  '213113',
  '213311',
  '213131',
  '311123',
  '311321',
  '331121',
  '312113',
  '312311',
  '332111',
  '314111',
  '221411',
  '431111',
  '111224',
  '111422',
  '121124',
  '121421',
  '141122',
  '141221',
  '112214',
  '112412',
  '122114',
  '122411',
  '142112',
  '142211',
  '241211',
  '221114',
  '413111',
  '241112',
  '134111',
  '111242',
  '121142',
  '121241',
  '114212',
  '124112',
  '124211',
  '411212',
  '421112',
  '421211',
  '212141',
  '214121',
  '412121',
  '111143',
  '111341',
  '131141',
  '114113',
  '114311',
  '411113',
  '411311',
  '113141',
  '114131',
  '311141',
  '411131',
  '211412',
  '211214',
  '211232',
  '2331112',
];
const START_B = 104;
const STOP = 106;

export function encodeCode128B(text: string): string | null {
  if (typeof text !== 'string' || !text) return null;
  const values: number[] = [];
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    if (code < 32 || code > 126) return null;
    values.push(code - 32);
  }
  let checksum = START_B;
  values.forEach((v, i) => {
    checksum += v * (i + 1);
  });
  checksum %= 103;

  const codes = [START_B, ...values, checksum, STOP];
  return codes.map((c) => PATTERNS[c]).join('');
}

/** Total module count of an encoded width string (for sizing the SVG). */
export function moduleCount(widths: string): number {
  let n = 0;
  for (const d of widths) n += Number(d);
  return n;
}

// ---------------------------------------------------------------------------
// Toolkit addition: pure SVG string builder.
// ---------------------------------------------------------------------------

/** XML attribute/text escaping. Every interpolated value goes through this. */
function xmlEscape(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface Code128SvgOptions {
  /** Width of one module in output units. Default 2. */
  moduleWidth?: number;
  /** Bar height in output units. Default 100. */
  height?: number;
  /** Quiet-zone margin in output units. Default 10. */
  margin?: number;
  /** Bar color. Must be a `#rgb`/`#rrggbb` hex string. Default '#000000'. */
  color?: string;
  /** Background color, same constraints. Default '#ffffff'. */
  background?: string;
}

/**
 * Encode `text` as Code 128-B and render it as a standalone SVG string.
 * Non-ASCII or empty input (which the encoder rejects with `null`) is a
 * typed `INVALID_INPUT`.
 */
export function code128ToSvg(text: string, options: Code128SvgOptions = {}): string {
  assertOptionsObject(options, 'code128ToSvg');
  const {
    moduleWidth = 2,
    height = 100,
    margin = 10,
    color = '#000000',
    background = '#ffffff',
  } = options;

  for (const [name, value] of [
    ['moduleWidth', moduleWidth],
    ['height', height],
  ] as const) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      throw new ToolkitError(
        'INVALID_INPUT',
        `code128ToSvg: ${name} must be a positive finite number, got ${String(value)}.`,
      );
    }
  }
  if (typeof margin !== 'number' || !Number.isFinite(margin) || margin < 0) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `code128ToSvg: margin must be a non-negative finite number, got ${String(margin)}.`,
    );
  }
  const hex = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
  if (
    typeof color !== 'string' ||
    typeof background !== 'string' ||
    !hex.test(color) ||
    !hex.test(background)
  ) {
    throw new ToolkitError(
      'INVALID_INPUT',
      'code128ToSvg: color and background must be #rgb or #rrggbb hex strings.',
    );
  }

  const widths = encodeCode128B(text);
  if (widths === null) {
    throw new ToolkitError(
      'INVALID_INPUT',
      'code128ToSvg: input contains characters outside Code 128-B printable ASCII (32–126).',
    );
  }

  const units = moduleCount(widths);
  const totalWidth = units * moduleWidth + margin * 2;
  const totalHeight = height + margin * 2;

  let bars = '';
  let x = margin;
  let isBar = true;
  for (const d of widths) {
    const w = Number(d) * moduleWidth;
    if (isBar) {
      bars += `<rect x="${x}" y="${margin}" width="${w}" height="${height}" fill="${xmlEscape(color)}"/>`;
    }
    x += w;
    isBar = !isBar;
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="${totalHeight}" ` +
    `viewBox="0 0 ${totalWidth} ${totalHeight}">` +
    `<rect width="${totalWidth}" height="${totalHeight}" fill="${xmlEscape(background)}"/>` +
    bars +
    `</svg>`
  );
}
