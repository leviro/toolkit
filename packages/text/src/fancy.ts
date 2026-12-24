/**
 * Fancy (Unicode Mathematical Alphanumeric) text styles.
 *
 * `mapText` codepoint arithmetic, double-struck exceptions
 * (ℂℍℕℙℚℝℤ), circled-digit special cases (⓪ and ①-⑨), and
 * strikethrough/underline combining-mark behaviour (only applied to
 * non-whitespace characters).
 *
 * HONEST SCOPE: only ASCII letters and digits are mapped — that is what the
 * Unicode Mathematical blocks contain. Arabic, accented Latin, and
 * punctuation pass through unchanged; the styled result renders correctly
 * only where the target font has the codepoint (some systems show tofu for
 * the Script block). Style names are kebab-case; the display names are in
 * the comments.
 */
import { ToolkitError } from '@leviro/toolkit-core';
import {
  enforceOutputChars,
  enforceTextChars,
  formatInvalidValue,
  type LimitsInput,
  requireOptionsObject,
  requireString,
  resolveTextLimits,
  type TextLimits,
} from './limits.js';

interface MapCfg {
  upper?: number;
  lower?: number;
  digit?: number;
  ex?: Readonly<Record<string, string>>;
  combine?: string;
}

function mapText(text: string, cfg: MapCfg, limits: TextLimits): string {
  const out: string[] = [];
  let outChars = 0;
  for (const ch of text) {
    let mapped = ch;
    const ex = cfg.ex?.[ch];
    if (ex) mapped = ex;
    else {
      const c = ch.codePointAt(0) ?? 0;
      if (c >= 65 && c <= 90 && cfg.upper != null)
        mapped = String.fromCodePoint(cfg.upper + (c - 65));
      else if (c >= 97 && c <= 122 && cfg.lower != null)
        mapped = String.fromCodePoint(cfg.lower + (c - 97));
      else if (c >= 48 && c <= 57 && cfg.digit != null)
        mapped = String.fromCodePoint(cfg.digit + (c - 48));
    }
    const piece = cfg.combine && mapped.trim() ? mapped + cfg.combine : mapped;
    outChars += piece.length;
    enforceOutputChars(outChars, limits, 'fancyText output');
    out.push(piece);
  }
  return out.join('');
}

const dstruckEx: Readonly<Record<string, string>> = {
  C: 'ℂ',
  H: 'ℍ',
  N: 'ℕ',
  P: 'ℙ',
  Q: 'ℚ',
  R: 'ℝ',
  Z: 'ℤ',
};

// Circled — ⓪ then ①-⑨, Ⓐ-Ⓩ / ⓐ-ⓩ.
function circled(t: string, limits: TextLimits): string {
  const out: string[] = [];
  let outChars = 0;
  for (const ch of t) {
    const c = ch.codePointAt(0) ?? 0;
    let piece = ch;
    if (c >= 65 && c <= 90) piece = String.fromCodePoint(0x24b6 + (c - 65));
    else if (c >= 97 && c <= 122) piece = String.fromCodePoint(0x24d0 + (c - 97));
    else if (c === 48) piece = '⓪';
    else if (c >= 49 && c <= 57) piece = String.fromCodePoint(0x2460 + (c - 49));
    outChars += piece.length;
    enforceOutputChars(outChars, limits, 'fancyText output');
    out.push(piece);
  }
  return out.join('');
}

const STYLES: Readonly<Record<string, (t: string, limits: TextLimits) => string>> = {
  bold: (t, l) => mapText(t, { upper: 0x1d400, lower: 0x1d41a, digit: 0x1d7ce }, l), // Bold
  italic: (t, l) => mapText(t, { upper: 0x1d434, lower: 0x1d44e, ex: { h: 'ℎ' } }, l), // Italic
  'bold-italic': (t, l) => mapText(t, { upper: 0x1d468, lower: 0x1d482 }, l), // Bold Italic
  script: (t, l) => mapText(t, { upper: 0x1d4d0, lower: 0x1d4ea }, l), // Script
  'double-struck': (t, l) =>
    mapText(t, { upper: 0x1d538, lower: 0x1d552, digit: 0x1d7d8, ex: dstruckEx }, l), // Double-struck
  'sans-bold': (t, l) => mapText(t, { upper: 0x1d5d4, lower: 0x1d5ee, digit: 0x1d7ec }, l), // Sans Bold
  monospace: (t, l) => mapText(t, { upper: 0x1d670, lower: 0x1d68a, digit: 0x1d7f6 }, l), // Monospace
  fullwidth: (t, l) => mapText(t, { upper: 0xff21, lower: 0xff41, digit: 0xff10 }, l), // Fullwidth
  circled, // Circled
  strikethrough: (t, l) => mapText(t, { combine: '\u0336' }, l), // Strikethrough
  underline: (t, l) => mapText(t, { combine: '\u0332' }, l), // Underline
};

export const FANCY_STYLES = Object.keys(STYLES) as Array<keyof typeof STYLES>;

export type FancyStyle = (typeof FANCY_STYLES)[number];

export interface FancyTextOptions {
  limits?: LimitsInput;
}

/**
 * Render ASCII text in one of eleven Unicode styled variants, e.g.
 * `fancyText('Hello 42', 'bold')` → '𝐇𝐞𝐥𝐥𝐨 𝟒𝟐'.
 */
export function fancyText(text: string, style: FancyStyle, options?: FancyTextOptions): string {
  requireString(text, 'text');
  requireOptionsObject(options, 'fancyText');
  if (typeof style !== 'string' || !Object.hasOwn(STYLES, style)) {
    throw new ToolkitError('INVALID_INPUT', `Unknown fancy style: ${formatInvalidValue(style)}.`, {
      details: { style, allowed: FANCY_STYLES },
    });
  }
  const limits = resolveTextLimits(options?.limits);
  enforceTextChars(text, limits, 'fancyText input');
  return (STYLES[style] as (t: string, l: TextLimits) => string)(text, limits);
}
