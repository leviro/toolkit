/**
 * `/color` — hex ⇄ rgb ⇄ hsl, WCAG 2.x contrast, and palette derivation,
 * as pure functions. No dependencies beyond core.
 *
 * WCAG honesty: contrast ratios follow the published formula (relative
 * luminance with the sRGB linearisation, 0.05 floor) — they are exact for
 * the sRGB colour space, which is all these functions speak.
 */
import { ToolkitError } from '@leviro/toolkit-core';
import { finiteNumber, inRange, roundTo } from './calculators/number.js';

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export interface Hsl {
  /** Hue, degrees [0, 360). */
  h: number;
  /** Saturation, percent [0, 100]. */
  s: number;
  /** Lightness, percent [0, 100]. */
  l: number;
}

const HEX_RE = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

/** `#abc` / `#aabbcc` (with or without `#`) → 0–255 channels. */
export function hexToRgb(hex: string): Rgb {
  if (typeof hex !== 'string') {
    throw new ToolkitError('INVALID_INPUT', `hexToRgb: expected a string, got ${typeof hex}.`);
  }
  const m = HEX_RE.exec(hex.trim());
  if (!m) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `hexToRgb: "${hex}" is not a hex colour (#rgb or #rrggbb).`,
    );
  }
  let h = m[1] as string;
  if (h.length === 3) h = h[0]! + h[0]! + h[1]! + h[1]! + h[2]! + h[2]!;
  return {
    r: parseInt(h.slice(0, 2), 16),
    g: parseInt(h.slice(2, 4), 16),
    b: parseInt(h.slice(4, 6), 16),
  };
}

function clamp255(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function assertRgb(rgb: Rgb, fnName: string): Rgb {
  if (!rgb || typeof rgb !== 'object') {
    throw new ToolkitError('INVALID_INPUT', `${fnName}: expected an RGB object.`);
  }
  for (const key of ['r', 'g', 'b'] as const) {
    if (
      typeof rgb[key] !== 'number' ||
      !Number.isFinite(rgb[key]) ||
      rgb[key] < 0 ||
      rgb[key] > 255
    ) {
      throw new ToolkitError(
        'INVALID_INPUT',
        `${fnName}: ${key} must be within [0, 255], got ${String(rgb[key])}.`,
      );
    }
  }
  return rgb;
}

/** Channels → `#rrggbb` (lowercase). */
export function rgbToHex(rgb: Rgb): string {
  const c = assertRgb(rgb, 'rgbToHex');
  const part = (v: number): string => clamp255(v).toString(16).padStart(2, '0');
  return `#${part(c.r)}${part(c.g)}${part(c.b)}`;
}

/** 0–255 channels → HSL (h degrees, s/l percent). Standard conversion. */
export function rgbToHsl(rgb: Rgb): Hsl {
  const c = assertRgb(rgb, 'rgbToHsl');
  const r = c.r / 255;
  const g = c.g / 255;
  const b = c.b / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l: roundTo(l * 100, 1) };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
  else if (max === g) h = ((b - r) / d + 2) / 6;
  else h = ((r - g) / d + 4) / 6;
  const hue = roundTo(h * 360, 1);
  return { h: hue >= 360 ? 0 : hue, s: roundTo(s * 100, 1), l: roundTo(l * 100, 1) };
}

/** HSL → 0–255 channels. */
export function hslToRgb(hsl: Hsl): Rgb {
  if (!hsl || typeof hsl !== 'object') {
    throw new ToolkitError('INVALID_INPUT', 'hslToRgb: expected an HSL object.');
  }
  const hRaw = finiteNumber(hsl.h, 'h');
  const h = ((hRaw % 360) + 360) % 360;
  const s = inRange(hsl.s, 's', 0, 100) / 100;
  const l = inRange(hsl.l, 'l', 0, 100) / 100;
  if (s === 0) {
    const v = clamp255(l * 255);
    return { r: v, g: v, b: v };
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const channel = (t: number): number => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return {
    r: clamp255(channel(h / 360 + 1 / 3) * 255),
    g: clamp255(channel(h / 360) * 255),
    b: clamp255(channel(h / 360 - 1 / 3) * 255),
  };
}

/** `#hex` ⇄ `rgb(r, g, b)` convenience pair. */
export function hexToRgbString(hex: string): string {
  const { r, g, b } = hexToRgb(hex);
  return `rgb(${String(r)}, ${String(g)}, ${String(b)})`;
}

export function rgbStringToHex(input: string): string {
  if (typeof input !== 'string') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `rgbStringToHex: expected a string, got ${input === null ? 'null' : typeof input}.`,
    );
  }
  const m =
    /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*(?:0(?:\.\d+)?|1(?:\.0+)?|\.\d+)\s*)?\)$/.exec(
      input.trim(),
    );
  if (!m) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `rgbStringToHex: "${input}" is not an rgb()/rgba() colour.`,
    );
  }
  return rgbToHex({ r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) });
}

/** sRGB channel → linear light (WCAG 2.x relative luminance step 1). */
function linearize(channel8: number): number {
  const c = channel8 / 255;
  return c <= 0.040_45 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** WCAG relative luminance (0 = black, 1 = white). */
export function relativeLuminance(color: string | Rgb): number {
  const rgb = typeof color === 'string' ? hexToRgb(color) : assertRgb(color, 'relativeLuminance');
  return 0.2126 * linearize(rgb.r) + 0.7152 * linearize(rgb.g) + 0.0722 * linearize(rgb.b);
}

export interface ContrastResult {
  /** Ratio, 1..21, rounded to 2 decimals (WCAG convention). */
  ratio: number;
  /** WCAG 2.1 thresholds. */
  aaNormal: boolean;
  aaLarge: boolean;
  aaaNormal: boolean;
  aaaLarge: boolean;
}

/**
 * WCAG contrast ratio between two colours: (L1 + 0.05) / (L2 + 0.05).
 * Thresholds: AA 4.5 normal / 3.0 large text; AAA 7.0 / 4.5.
 */
export function contrastRatio(foreground: string, background: string): ContrastResult {
  const l1 = relativeLuminance(foreground);
  const l2 = relativeLuminance(background);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  const ratio = roundTo((hi + 0.05) / (lo + 0.05), 2);
  return {
    ratio,
    aaNormal: ratio >= 4.5,
    aaLarge: ratio >= 3,
    aaaNormal: ratio >= 7,
    aaaLarge: ratio >= 4.5,
  };
}

export interface Palette {
  /** The input colour. */
  base: string;
  /** Base lightened/darkened in fixed steps — a usable ramp. */
  shades: string[];
  /** Hue rotations at constant S/L — analogous + complementary + triadic. */
  harmonies: {
    complementary: string;
    analogousLeft: string;
    analogousRight: string;
    triadicLeft: string;
    triadicRight: string;
  };
  /** Tints toward white / tones toward grey at 10% steps. */
  tints: string[];
  tones: string[];
}

const TINT_STEPS = [0.1, 0.2, 0.3, 0.4, 0.5];
const SHADE_STEPS = [0.2, 0.4, 0.6, 0.8];

/**
 * Derive a palette from one colour: a lightness ramp, tint/toné steps, and
 * the classic hue harmonies. Deterministic — the same input always gives
 * the same palette (no random generators, no "vibes").
 */
export function generatePalette(hex: string): Palette {
  const { h, s, l } = rgbToHsl(hexToRgb(hex));
  const at = (hh: number, ss: number, ll: number): string =>
    rgbToHex(
      hslToRgb({
        h: ((hh % 360) + 360) % 360,
        s: Math.max(0, Math.min(100, ss)),
        l: Math.max(0, Math.min(100, ll)),
      }),
    );

  return {
    base: rgbToHex(hexToRgb(hex)),
    shades: SHADE_STEPS.map((k) => at(h, s, l * (1 - k))),
    harmonies: {
      complementary: at(h + 180, s, l),
      analogousLeft: at(h - 30, s, l),
      analogousRight: at(h + 30, s, l),
      triadicLeft: at(h - 120, s, l),
      triadicRight: at(h + 120, s, l),
    },
    tints: TINT_STEPS.map((k) => at(h, s, l + (100 - l) * k)),
    tones: TINT_STEPS.map((k) => at(h, s * (1 - k), l)),
  };
}
