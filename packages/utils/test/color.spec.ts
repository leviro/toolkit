/**
 * `/color` — hex/rgb/hsl conversions, WCAG contrast, palettes. Contrast pins
 * come from the published WCAG examples (black-on-white is exactly 21), and
 * the pollution cases verify the hex regex refuses everything it should.
 */

import { isToolkitError } from '@leviro/toolkit-core';
import { describe, expect, it } from 'vitest';
import {
  contrastRatio,
  generatePalette,
  hexToRgb,
  hexToRgbString,
  hslToRgb,
  relativeLuminance,
  rgbStringToHex,
  rgbToHex,
  rgbToHsl,
} from '../src/color.js';

function expectCode(fn: () => unknown, code: string): void {
  let err: unknown = null;
  try {
    fn();
  } catch (e) {
    err = e;
  }
  expect(isToolkitError(err)).toBe(true);
  if (isToolkitError(err)) expect(err.code).toBe(code);
}

describe('color — hex ⇄ rgb', () => {
  it('parses #rrggbb and #rgb, with or without #', () => {
    expect(hexToRgb('#ff0000')).toEqual({ r: 255, g: 0, b: 0 });
    expect(hexToRgb('00ff00')).toEqual({ r: 0, g: 255, b: 0 });
    expect(hexToRgb('#0af')).toEqual({ r: 0, g: 170, b: 255 });
    expect(hexToRgb('#FF8800')).toEqual({ r: 255, g: 136, b: 0 });
  });

  it('formats channels back to lowercase hex', () => {
    expect(rgbToHex({ r: 255, g: 136, b: 0 })).toBe('#ff8800');
    expect(rgbToHex({ r: 0, g: 0, b: 0 })).toBe('#000000');
  });

  it('round-trips', () => {
    for (const hex of ['#123456', '#ffffff', '#0a0b0c', '#abc']) {
      expect(rgbToHex(hexToRgb(hex))).toBe(hex === '#abc' ? '#aabbcc' : hex);
    }
  });

  it('rejects malformed hex — including pollution-shaped strings', () => {
    for (const bad of [
      '',
      '#',
      '#gggggg',
      '#12345',
      '#1234567',
      'constructor',
      '__proto__',
      '#12 456',
      'rgb(1,2,3)',
      'deadbeefextra',
    ]) {
      expectCode(() => hexToRgb(bad), 'INVALID_INPUT');
    }
    expectCode(() => rgbToHex({ r: 256, g: 0, b: 0 }), 'INVALID_INPUT');
    expectCode(() => rgbToHex({ r: -1, g: 0, b: 0 }), 'INVALID_INPUT');
    expectCode(() => rgbToHex({ r: 1.5, g: NaN, b: 0 }), 'INVALID_INPUT');
  });

  it('rgb() string pair', () => {
    expect(hexToRgbString('#ff8800')).toBe('rgb(255, 136, 0)');
    expect(rgbStringToHex('rgb(255, 136, 0)')).toBe('#ff8800');
    expect(rgbStringToHex('rgba(255, 136, 0, 0.5)')).toBe('#ff8800');
    expectCode(() => rgbStringToHex('hsl(0, 100%, 50%)'), 'INVALID_INPUT');
    expectCode(() => rgbStringToHex('rgb(999, 0, 0)'), 'INVALID_INPUT'); // \d{1,3} matches 999 but rgbToHex range-checks
    expectCode(() => rgbStringToHex('rgba(1, 2, 3, 1.2.3)'), 'INVALID_INPUT');
    expectCode(() => rgbStringToHex('rgba(1, 2, 3, 2)'), 'INVALID_INPUT');
  });
});

describe('color — rgb ⇄ hsl', () => {
  it('converts the primary anchors', () => {
    expect(rgbToHsl({ r: 255, g: 0, b: 0 })).toEqual({ h: 0, s: 100, l: 50 });
    expect(rgbToHsl({ r: 0, g: 255, b: 0 })).toEqual({ h: 120, s: 100, l: 50 });
    expect(rgbToHsl({ r: 0, g: 0, b: 255 })).toEqual({ h: 240, s: 100, l: 50 });
    expect(rgbToHsl({ r: 255, g: 255, b: 255 })).toEqual({ h: 0, s: 0, l: 100 });
    expect(rgbToHsl({ r: 0, g: 0, b: 0 })).toEqual({ h: 0, s: 0, l: 0 });
  });

  it('round-trips saturated colors through hsl', () => {
    for (const rgb of [
      { r: 255, g: 0, b: 0 },
      { r: 0, g: 128, b: 255 },
      { r: 18, g: 52, b: 86 },
    ]) {
      const back = hslToRgb(rgbToHsl(rgb));
      expect(Math.abs(back.r - rgb.r)).toBeLessThanOrEqual(1);
      expect(Math.abs(back.g - rgb.g)).toBeLessThanOrEqual(1);
      expect(Math.abs(back.b - rgb.b)).toBeLessThanOrEqual(1);
    }
  });

  it('hsl normalises out-of-range hues and rejects bad s/l', () => {
    expect(hslToRgb({ h: -120, s: 100, l: 50 })).toEqual(hslToRgb({ h: 240, s: 100, l: 50 }));
    expectCode(() => hslToRgb({ h: 0, s: 101, l: 50 }), 'INVALID_INPUT');
    expectCode(() => hslToRgb({ h: 0, s: 50, l: -1 }), 'INVALID_INPUT');
    expectCode(() => hslToRgb({ h: Number.POSITIVE_INFINITY, s: 100, l: 50 }), 'INVALID_INPUT');
    expectCode(() => rgbToHsl({ r: Number.NaN, g: 0, b: 0 }), 'INVALID_INPUT');
    expectCode(() => relativeLuminance({ r: 300, g: 0, b: 0 }), 'INVALID_INPUT');

    const nearRed = rgbToHsl({ r: 255, g: 0, b: 0.01 });
    expect(nearRed.h).toBeGreaterThanOrEqual(0);
    expect(nearRed.h).toBeLessThan(360);
    expect(nearRed.h).toBe(0);
  });
});

describe('color — WCAG contrast', () => {
  it('black on white is exactly 21 and passes everything', () => {
    const r = contrastRatio('#000000', '#ffffff');
    expect(r.ratio).toBe(21);
    expect(r).toMatchObject({ aaNormal: true, aaLarge: true, aaaNormal: true, aaaLarge: true });
  });

  it('identical colors are 1 and pass nothing', () => {
    const r = contrastRatio('#336699', '#336699');
    expect(r.ratio).toBe(1);
    expect(r.aaNormal).toBe(false);
    expect(r.aaaNormal).toBe(false);
  });

  it('the classic #767676-on-white AA boundary passes normal text', () => {
    const r = contrastRatio('#767676', '#ffffff');
    expect(r.ratio).toBeGreaterThanOrEqual(4.5);
    expect(r.aaNormal).toBe(true);
    expect(r.aaaNormal).toBe(false); // 4.54 < 7
  });

  it('luminance anchors', () => {
    expect(relativeLuminance('#000000')).toBe(0);
    expect(relativeLuminance('#ffffff')).toBeCloseTo(1, 10);
  });

  it('rejects non-hex input', () => {
    expectCode(() => contrastRatio('red', '#ffffff'), 'INVALID_INPUT');
  });
});

describe('color — palettes', () => {
  it('is deterministic', () => {
    expect(generatePalette('#336699')).toEqual(generatePalette('#336699'));
  });

  it('produces the documented shape', () => {
    const p = generatePalette('#ff8800');
    expect(p.base).toBe('#ff8800');
    expect(p.shades).toHaveLength(4);
    expect(p.tints).toHaveLength(5);
    expect(p.tones).toHaveLength(5);
    for (const hex of [...p.shades, ...p.tints, ...p.tones, p.harmonies.complementary]) {
      expect(hex).toMatch(/^#[0-9a-f]{6}$/);
    }
    // shades darken, tints lighten
    const lum = (hex: string): number => relativeLuminance(hex);
    expect(lum(p.shades[0] as string)).toBeLessThan(lum('#ff8800'));
    expect(lum(p.shades[3] as string)).toBeLessThan(lum(p.shades[0] as string));
    expect(lum(p.tints[4] as string)).toBeGreaterThan(lum('#ff8800'));
  });

  it('complementary of a hue is 180° away', () => {
    const p = generatePalette('#ff0000'); // h=0
    expect(p.harmonies.complementary).toBe('#00ffff'); // h=180 cyan
  });

  it('grayscale stays gray through every derivation', () => {
    const p = generatePalette('#808080');
    for (const hex of [...p.shades, ...p.tints, ...p.tones]) {
      const { r, g, b } = hexToRgb(hex);
      expect(r).toBe(g);
      expect(g).toBe(b);
    }
  });
});
