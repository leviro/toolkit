import { describe, expect, it } from 'vitest';
import { findSocialPreset, presetRatio, SOCIAL_PRESETS } from '../src/presets.js';

describe('SOCIAL_PRESETS', () => {
  it('covers the placements the image tools export for', () => {
    expect(SOCIAL_PRESETS.length).toBeGreaterThanOrEqual(8);
    const keys = SOCIAL_PRESETS.map((p) => p.key);
    expect(new Set(keys).size).toBe(keys.length); // unique keys
    expect(keys).toContain('ig-square');
    expect(keys).toContain('og-image');
  });

  it('every entry is a concrete positive pixel pair with a verbatim label', () => {
    for (const preset of SOCIAL_PRESETS) {
      expect(Number.isSafeInteger(preset.width)).toBe(true);
      expect(Number.isSafeInteger(preset.height)).toBe(true);
      expect(preset.width).toBeGreaterThan(0);
      expect(preset.height).toBeGreaterThan(0);
      expect(preset.label.length).toBeGreaterThan(0);
    }
  });

  it('pins the well-known dimensions', () => {
    expect(findSocialPreset('ig-square')).toMatchObject({ width: 1080, height: 1080 });
    expect(findSocialPreset('og-image')).toMatchObject({ width: 1200, height: 630 });
    expect(findSocialPreset('yt-thumb')).toMatchObject({ width: 1280, height: 720 });
  });

  it('findSocialPreset is undefined for unknown keys (no fallback size)', () => {
    expect(findSocialPreset('tiktok-reel')).toBeUndefined();
    expect(findSocialPreset('')).toBeUndefined();
  });

  it('presetRatio is width/height, usable to drive a crop box', () => {
    const portrait = findSocialPreset('ig-portrait');
    expect(portrait).toBeDefined();
    expect(presetRatio(portrait!)).toBeCloseTo(1080 / 1350, 12);
    expect(presetRatio(SOCIAL_PRESETS[0]!)).toBeCloseTo(1, 12); // ig-square
  });
});
