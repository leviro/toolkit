/**
 * The audio format whitelist and the internal codec map.
 *
 * The caller can only ever SELECT a format by key; the codec strings below
 * are the only codec values that can reach a generated argument. This is the
 * injection boundary: no caller-supplied string is ever passed through as a
 * codec, muxer, or filter value.
 */
import { ToolkitError } from '@leviro/toolkit-core';

export const AUDIO_FORMATS = [
  'mp3',
  'wav',
  'ogg',
  'opus',
  'flac',
  'aac',
  'm4a',
  'wma',
  'amr',
  'aiff',
] as const;

export type AudioFormat = (typeof AUDIO_FORMATS)[number];

const CODEC_BY_FORMAT: Record<AudioFormat, string> = {
  mp3: 'libmp3lame',
  wav: 'pcm_s16le',
  ogg: 'libvorbis',
  opus: 'libopus',
  flac: 'flac',
  aac: 'aac',
  m4a: 'aac',
  wma: 'wmav2',
  amr: 'libopencore_amrnb',
  aiff: 'pcm_s16be',
};

/**
 * Resolve a caller-provided format key (or undefined) to the internal codec
 * string. Anything not exactly in the whitelist — including every string —
 * is INVALID_INPUT before it can reach an argument.
 */
export function codecFor(format: unknown): string {
  if (typeof format !== 'string' || !(AUDIO_FORMATS as readonly string[]).includes(format)) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `Unknown audio format ${JSON.stringify(format)}. Allowed: ${AUDIO_FORMATS.join(', ')}.`,
      { details: { format: String(format) } },
    );
  }
  return CODEC_BY_FORMAT[format as AudioFormat];
}

export function isAudioFormat(value: unknown): value is AudioFormat {
  return typeof value === 'string' && (AUDIO_FORMATS as readonly string[]).includes(value);
}
