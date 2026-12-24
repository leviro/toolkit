/**
 * Pure FFmpeg argument builders for video.
 *
 * Same contract and same injection boundary as `@leviro/toolkit-audio`:
 * plans reference input/output through opaque tokens a runner substitutes
 * with paths IT generated, formats and codecs come from internal whitelists,
 * and every number is validated and re-serialized. The one place a number
 * reaches a filter expression (`maxHeightPx` inside a `scale` filter) is
 * re-serialized from a validated integer, so the filter string can only ever
 * contain the static syntax around a plain decimal.
 *
 * `FfmpegPlan`, `INPUT_TOKEN` and `OUTPUT_TOKEN` are re-declared here rather
 * than imported from `@leviro/toolkit-audio`: TypeScript interfaces are
 * structural, so the two packages' plans and runners interoperate without a
 * dependency between them (recorded decision — keeps both packages
 * core-only, per the package matrix).
 */
import { ToolkitError } from '@leviro/toolkit-core';
import { assertSeconds, num } from './validators.js';

/** Token a runner replaces with the path of the written input file. */
export const INPUT_TOKEN = '%input%';
/** Token a runner replaces with the path of the output file. */
export const OUTPUT_TOKEN = '%output%';

export interface FfmpegPlan {
  readonly args: readonly string[];
  /** Container extension this plan produces, when the builder knows it. */
  readonly outputExt?: string;
}

export const VIDEO_FORMATS = ['mp4', 'webm'] as const;
export type VideoFormat = (typeof VIDEO_FORMATS)[number];

export const VIDEO_QUALITIES = ['high', 'medium', 'low'] as const;
export type VideoQuality = (typeof VIDEO_QUALITIES)[number];

/**
 * CRF tables: mp4 {high:20, medium:26, low:32},
 * webm {high:28, medium:34, low:40}.
 */
const CRF: Record<VideoFormat, Record<VideoQuality, string>> = {
  mp4: { high: '20', medium: '26', low: '32' },
  webm: { high: '28', medium: '34', low: '40' },
};

/** Per-format default audio bitrates. */
const DEFAULT_AUDIO_BITRATE: Record<VideoFormat, string> = { mp4: '128k', webm: '96k' };

function requireOptions(value: unknown, fn: string): asserts value is object {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ToolkitError('INVALID_INPUT', `${fn} expects an options object.`);
  }
}

function assertOptionalBoolean(value: unknown, label: string): void {
  if (value !== undefined && typeof value !== 'boolean') {
    throw new ToolkitError('INVALID_INPUT', `${label} must be a boolean.`);
  }
}

function resolveFormat(value: unknown, fn: string): VideoFormat {
  if (typeof value !== 'string' || !(VIDEO_FORMATS as readonly string[]).includes(value)) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `Unknown video format ${JSON.stringify(value)}. Allowed: ${VIDEO_FORMATS.join(', ')}.`,
      { details: { fn, format: String(value) } },
    );
  }
  return value as VideoFormat;
}

function resolveQuality(value: unknown): VideoQuality {
  if (value === undefined) return 'medium';
  if (typeof value !== 'string' || !(VIDEO_QUALITIES as readonly string[]).includes(value)) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `Unknown quality ${JSON.stringify(value)}. Allowed: ${VIDEO_QUALITIES.join(', ')}.`,
      { details: { value: String(value) } },
    );
  }
  return value as VideoQuality;
}

function assertAudioBitrateKbps(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 8 || value > 1536) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `audioBitrateKbps must be a finite number in [8, 1536], got ${String(value)}.`,
      { details: { value: String(value) } },
    );
  }
  return value;
}

function assertVideoBitrateKbps(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 16 || value > 50000) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `videoBitrateKbps must be a finite number in [16, 50000], got ${String(value)}.`,
      { details: { value: String(value) } },
    );
  }
  return value;
}

function assertMaxHeightPx(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 144 || value > 4320) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `maxHeightPx must be an integer in [144, 4320], got ${String(value)}.`,
      { details: { value: String(value) } },
    );
  }
  return value;
}

export interface MuteVideoOptions {
  /** Unused placeholder kept for symmetry; muting never re-encodes. */
  copy?: boolean;
}

/**
 * Remove the audio track, copying the video stream. Fast and lossless; the
 * output container is the input's, so a runner falls back to `inputExt`.
 */
export function muteVideo(options: MuteVideoOptions = {}): FfmpegPlan {
  requireOptions(options, 'muteVideo');
  assertOptionalBoolean(options.copy, 'copy');
  if (options.copy === false) {
    throw new ToolkitError(
      'INVALID_INPUT',
      'muteVideo always stream-copies video; copy: false is invalid.',
    );
  }
  return { args: ['-i', INPUT_TOKEN, '-an', '-c:v', 'copy', OUTPUT_TOKEN] };
}

export interface TrimVideoOptions {
  startSec: number;
  endSec?: number;
  durationSec?: number;
  /**
   * Stream copy instead of re-encode. NOT the default, unlike audio trim:
   * video stream-copy cuts snap to keyframes, which can be a second or more
   * away from the requested point — silently misleading for a trimmer. Pass
   * `copy: true` to accept keyframe-snapped cuts in exchange for speed.
   */
  copy?: boolean;
  /** Target format when re-encoding (default mp4). */
  format?: string;
  quality?: string;
  maxHeightPx?: number;
}

/**
 * Trim video. Default: re-encode (frame-accurate) to mp4/H.264 with the
 * veryfast preset and medium-quality CRF.
 *
 * Uses input seeking (`-ss` before `-i`). When `endSec` is given, `-to` is
 * placed before `-i` as well so FFmpeg evaluates it in input timestamps
 * (`[startSec, endSec]`); when `durationSec` is given, `-t` is placed after
 * `-i` for the output duration.
 */
export function trimVideo(options: TrimVideoOptions): FfmpegPlan {
  requireOptions(options, 'trimVideo');
  assertOptionalBoolean(options.copy, 'copy');
  const startSec = assertSeconds(options.startSec, 'startSec');
  const hasEnd = options.endSec !== undefined;
  const hasDuration = options.durationSec !== undefined;
  if (hasEnd === hasDuration) {
    throw new ToolkitError('INVALID_INPUT', 'Provide exactly one of endSec or durationSec.');
  }
  let endSec: number | undefined;
  let durationSec: number | undefined;
  if (hasEnd) {
    endSec = assertSeconds(options.endSec, 'endSec');
    if (endSec <= startSec) {
      throw new ToolkitError('INVALID_INPUT', 'endSec must be greater than startSec.', {
        details: { startSec, endSec },
      });
    }
  } else {
    durationSec = assertSeconds(options.durationSec, 'durationSec');
    if (durationSec <= 0) {
      throw new ToolkitError('INVALID_INPUT', 'durationSec must be greater than 0.', {
        details: { durationSec },
      });
    }
  }

  if (options.copy === true) {
    if (
      options.format !== undefined ||
      options.quality !== undefined ||
      options.maxHeightPx !== undefined
    ) {
      throw new ToolkitError(
        'INVALID_INPUT',
        'copy: true cannot be combined with format, quality, or maxHeightPx.',
      );
    }
  }

  const args: string[] = [];
  if (startSec > 0) args.push('-ss', num(startSec));
  if (endSec !== undefined) args.push('-to', num(endSec));
  args.push('-i', INPUT_TOKEN);
  if (durationSec !== undefined) args.push('-t', num(durationSec));

  if (options.copy === true) {
    args.push('-c', 'copy', OUTPUT_TOKEN);
    return { args };
  }

  const format = resolveFormat(options.format === undefined ? 'mp4' : options.format, 'trimVideo');
  const quality = resolveQuality(options.quality);
  args.push(...videoTail(format, quality, options));
  args.push(OUTPUT_TOKEN);
  return { args, outputExt: format };
}

export interface ConvertVideoOptions {
  /** Target container: 'mp4' (H.264/AAC) or 'webm' (VP9/Opus). Required. */
  format: string;
  /** CRF quality tier; default 'medium'. */
  quality?: string;
  /**
   * Downscale so the height is at most this many pixels (width scales
   * proportionally, rounded to even). Integer 144..4320.
   */
  maxHeightPx?: number;
  /**
   * Override the video bitrate (kbps). Setting this switches the video
   * encoder to average-bitrate mode and replaces the CRF quality tier —
   * for webm that means `-b:v Nk` instead of the CRF mode `-b:v 0`.
   */
  videoBitrateKbps?: number;
  /** Audio bitrate in kbps. Defaults per format: mp4 128k, webm 96k. */
  audioBitrateKbps?: number;
}

/**
 * The video/audio encode tail:
 * mp4 → libx264 veryfast + CRF table + aac + `-movflags +faststart`;
 * webm → libvpx-vp9 CRF mode (`-b:v 0 -crf N -cpu-used 5 -row-mt 1`) +
 * libopus.
 */
function videoTail(
  format: VideoFormat,
  quality: VideoQuality,
  options: {
    maxHeightPx?: number;
    videoBitrateKbps?: number;
    audioBitrateKbps?: number;
  },
): string[] {
  const args: string[] = [];
  if (options.maxHeightPx !== undefined) {
    // The scale filter, with the height re-serialized from a validated
    // integer — the only characters this can contribute are digits.
    args.push('-vf', `scale=-2:'min(${num(assertMaxHeightPx(options.maxHeightPx))},ih)'`);
  }
  const audioBitrate =
    options.audioBitrateKbps === undefined
      ? DEFAULT_AUDIO_BITRATE[format]
      : `${num(assertAudioBitrateKbps(options.audioBitrateKbps))}k`;

  if (options.videoBitrateKbps !== undefined) {
    // ABR mode replaces the CRF tier (documented on the option).
    args.push('-c:v', format === 'mp4' ? 'libx264' : 'libvpx-vp9');
    args.push('-b:v', `${num(assertVideoBitrateKbps(options.videoBitrateKbps))}k`);
  } else if (format === 'mp4') {
    args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', CRF.mp4[quality]);
  } else {
    args.push(
      '-c:v',
      'libvpx-vp9',
      '-b:v',
      '0',
      '-crf',
      CRF.webm[quality],
      '-cpu-used',
      '5',
      '-row-mt',
      '1',
    );
  }

  args.push('-c:a', format === 'mp4' ? 'aac' : 'libopus', '-b:a', audioBitrate);
  if (format === 'mp4') args.push('-movflags', '+faststart');
  return args;
}

/**
 * Convert between video containers/codecs. `format` is required.
 */
export function convertVideo(options: ConvertVideoOptions): FfmpegPlan {
  requireOptions(options, 'convertVideo');
  const format = resolveFormat(options.format, 'convertVideo');
  const quality = resolveQuality(options.quality);
  const args: string[] = ['-i', INPUT_TOKEN];
  args.push(...videoTail(format, quality, options));
  args.push(OUTPUT_TOKEN);
  return { args, outputExt: format };
}
