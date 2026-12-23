/**
 * Social-media output sizes for the image tools (pre-launch checklist §8.4).
 *
 * These are pixel dimensions, not aspect ratios. The resizer already offers
 * ratios, and a ratio is not the thing anyone actually wants here: "1:1" still
 * leaves you guessing whether Instagram wants 1080 or 1440, and guessing wrong
 * costs a re-upload and a visibly resampled image.
 *
 * Every entry is a size the platform publishes as its recommended upload
 * dimension. They do change — platforms revise these without notice — so the
 * list is deliberately short and covers the placements people actually export
 * for, rather than being an exhaustive table that would rot faster than anyone
 * would notice.
 *
 * `label` is intentionally not translated. "Instagram post" is a proper noun
 * plus a placement name, and the pixel pair carries the meaning in any
 * language; running these through a translator produces worse Arabic than
 * leaving them alone.
 */
export interface SocialPreset {
  key: string;
  /** Platform and placement, shown verbatim in both locales. */
  label: string;
  width: number;
  height: number;
}

export const SOCIAL_PRESETS: readonly SocialPreset[] = [
  { key: 'ig-square', label: 'Instagram post', width: 1080, height: 1080 },
  { key: 'ig-portrait', label: 'Instagram portrait', width: 1080, height: 1350 },
  { key: 'ig-story', label: 'Instagram story', width: 1080, height: 1920 },
  { key: 'x-post', label: 'X post', width: 1600, height: 900 },
  { key: 'x-header', label: 'X header', width: 1500, height: 500 },
  { key: 'li-post', label: 'LinkedIn post', width: 1200, height: 627 },
  { key: 'li-banner', label: 'LinkedIn banner', width: 1584, height: 396 },
  { key: 'fb-cover', label: 'Facebook cover', width: 1200, height: 630 },
  { key: 'yt-thumb', label: 'YouTube thumbnail', width: 1280, height: 720 },
  { key: 'og-image', label: 'Open Graph image', width: 1200, height: 630 },
] as const;

/** Aspect ratio of a preset, for driving a crop box. */
export function presetRatio(preset: SocialPreset): number {
  return preset.width / preset.height;
}

export function findSocialPreset(key: string): SocialPreset | undefined {
  return SOCIAL_PRESETS.find((preset) => preset.key === key);
}
