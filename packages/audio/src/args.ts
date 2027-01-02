/**
 * Pure FFmpeg argument builders.
 *
 * Every builder returns an `FfmpegPlan` whose `args` reference the input and
 * output through opaque tokens (`%input%` / `%output%`) instead of file names.
 * A runner substitutes the tokens with paths it generated itself, so a file
 * name — the one thing a caller must never control in an argv — never enters
 * the argument list at all.
 *
 * Injection boundary: formats are whitelist keys, codecs come from the
 * internal map in `formats.ts`, and every number is validated and
 * re-serialized. No caller-supplied string is ever emitted as an argument.
 */
import { ToolkitError } from '@leviro/toolkit-core';
import { codecFor } from './formats.js';
import {
  assertBitrateKbps,
  assertChannels,
  assertSampleRateHz,
  assertSeconds,
  num,
} from './limits.js';

/** Token a runner replaces with the path of the written input file. */
export const INPUT_TOKEN = '%input%';
/** Token a runner replaces with the path of the output file. */
export const OUTPUT_TOKEN = '%output%';

/**
 * A validated FFmpeg invocation, minus the binary and the file paths.
 * Hand it to any `FfmpegRunner` (see `@leviro/toolkit-video/node-ffmpeg`,
 * `@leviro/toolkit-video/browser-ffmpeg`, or a caller-owned implementation —
 * the interface is structural).
 */
export interface FfmpegPlan {
  readonly args: readonly string[];
  /**
   * Container extension this plan produces, when the builder knows it
   * (extract/convert/voice-note). A runner uses it for the output file name;
   * when absent (e.g. stream-copy trim, whose container is the input's), the
   * runner falls back to the caller's `outputExt`.
   */
  readonly outputExt?: string;
}

export interface EncodeOptions {
  /** Output format (whitelist key). Omitted = stream copy where allowed. */
  format?: string;
  /** Audio bitrate in kbps (8..1536). */
  bitrateKbps?: number;
  /** Output sample rate in Hz (integer, 4000..384000). */
  sampleRateHz?: number;
  /** Channel count (integer, 1..16). */
  channels?: number;
}

export interface TrimAudioOptions extends EncodeOptions {
  /** Start position in seconds (input seek — fast, standard for trimmers). */
  startSec: number;
  /** End position in seconds (exclusive). Mutually exclusive with durationSec. */
  endSec?: number;
  /** Length in seconds from startSec. Mutually exclusive with endSec. */
  durationSec?: number;
  /**
   * Force stream copy (no re-encode). This is also the default when no
   * `format` is given: audio stream-copy cuts land on frame boundaries for
   * every whitelisted codec and cost no quality. Pass `format` to re-encode.
   */
  copy?: boolean;
}

export interface ExtractAudioOptions extends EncodeOptions {
  /** Target format. Defaults to `mp3`. */
  format?: string;
}

export interface ConvertAudioOptions extends EncodeOptions {
  /** Target format (whitelist key) — REQUIRED for conversion. */
  format: string;
}

export type OpusApplication = 'voip' | 'audio';

export interface VoiceNoteOptions extends Omit<EncodeOptions, 'format'> {
  /**
   * Opus bitrate in kbps. Defaults to 32 — transparent for speech at a
   * fraction of the bytes, the voice-note trade. Override for music.
   */
  bitrateKbps?: number;
  /** Force mono. Defaults to true (voice notes are mono). */
  mono?: boolean;
  /**
   * Optional libopus `-application` tuning (`'voip'` for speech/voice notes,
   * `'audio'` for general audio/music). Omitted = `-application` is not emitted.
   */
  application?: OpusApplication;
}

const LOSSLESS_FORMATS = new Set(['wav', 'flac', 'aiff']);
const OPUS_SAMPLE_RATES = new Set([8000, 12000, 16000, 24000, 48000]);

function assertOpusSampleRate(sampleRateHz: number): number {
  if (!OPUS_SAMPLE_RATES.has(sampleRateHz)) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `Opus sampleRateHz must be one of 8000, 12000, 16000, 24000, 48000, got ${String(sampleRateHz)}.`,
      { details: { sampleRateHz } },
    );
  }
  return sampleRateHz;
}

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

function encodeTail(options: EncodeOptions, codec: string, format: string): string[] {
  if (options.bitrateKbps !== undefined && LOSSLESS_FORMATS.has(format)) {
    throw new ToolkitError('INVALID_INPUT', `${format} is lossless; bitrateKbps does not apply.`, {
      details: { format },
    });
  }
  const args = ['-c:a', codec];
  if (options.bitrateKbps !== undefined) {
    args.push('-b:a', `${num(assertBitrateKbps(options.bitrateKbps))}k`);
  }
  if (options.sampleRateHz !== undefined) {
    const hz = assertSampleRateHz(options.sampleRateHz);
    args.push('-ar', num(codec === 'libopus' ? assertOpusSampleRate(hz) : hz));
  }
  if (options.channels !== undefined) {
    args.push('-ac', num(assertChannels(options.channels)));
  }
  return args;
}

/**
 * Trim audio. Default: stream copy (fast, no re-encode, frame-boundary
 * exact). Pass `format` (or `copy: false`) to re-encode.
 *
 * Uses input seeking (`-ss` before `-i`). When `endSec` is given, `-to` is
 * placed before `-i` as well so FFmpeg evaluates it in input timestamps
 * (`[startSec, endSec]`); when `durationSec` is given, `-t` is placed after
 * `-i` for the output duration.
 */
export function trimAudio(options: TrimAudioOptions): FfmpegPlan {
  requireOptions(options, 'trimAudio');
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
      options.bitrateKbps !== undefined ||
      options.sampleRateHz !== undefined ||
      options.channels !== undefined
    ) {
      throw new ToolkitError(
        'INVALID_INPUT',
        'copy: true cannot be combined with format, bitrateKbps, sampleRateHz, or channels.',
      );
    }
  }

  const shouldReencode = options.format !== undefined || options.copy === false;
  if (!shouldReencode) {
    if (
      options.bitrateKbps !== undefined ||
      options.sampleRateHz !== undefined ||
      options.channels !== undefined
    ) {
      throw new ToolkitError(
        'INVALID_INPUT',
        'Stream-copy trim cannot be combined with bitrateKbps, sampleRateHz, or channels; specify format or copy: false to re-encode.',
      );
    }
  }

  const args: string[] = [];
  if (startSec > 0) args.push('-ss', num(startSec));
  if (endSec !== undefined) args.push('-to', num(endSec));
  args.push('-i', INPUT_TOKEN);
  if (durationSec !== undefined) args.push('-t', num(durationSec));

  if (shouldReencode) {
    // An explicit format always goes through the whitelist — null and junk
    // fail instead of silently defaulting to mp3.
    const format = options.format === undefined ? 'mp3' : options.format;
    args.push('-vn', ...encodeTail(options, codecFor(format), format));
    args.push(OUTPUT_TOKEN);
    return { args, outputExt: format };
  }
  args.push('-c', 'copy', OUTPUT_TOKEN);
  return { args };
}

/**
 * Extract the audio track of a video (or any container) into a standalone
 * audio file. `-vn` drops the video, default target mp3.
 */
export function extractAudio(options: ExtractAudioOptions = {}): FfmpegPlan {
  requireOptions(options, 'extractAudio');
  // `undefined` means "not specified" → mp3 default; an explicit null (or any
  // junk) goes through the whitelist and fails, rather than silently defaulting.
  const format: string = options.format === undefined ? 'mp3' : options.format;
  const codec = codecFor(format);
  const args: string[] = ['-i', INPUT_TOKEN, '-vn'];
  args.push(...encodeTail(options, codec, format));
  args.push(OUTPUT_TOKEN);
  return { args, outputExt: format };
}

/**
 * Convert between audio formats. `format` is required — a conversion without
 * a target is a no-op the caller almost certainly mistyped.
 *
 * `-vn` (audio-only containers), `-c:a <codec>`, `-b:a Nk`
 * for lossy targets; lossless formats (wav, flac, aiff) reject `bitrateKbps`
 * rather than silently dropping it.
 */
export function convertAudio(options: ConvertAudioOptions): FfmpegPlan {
  requireOptions(options, 'convertAudio');
  const codec = codecFor(options.format);
  const args: string[] = ['-i', INPUT_TOKEN, '-vn'];
  args.push(...encodeTail(options, codec, options.format));
  args.push(OUTPUT_TOKEN);
  return { args, outputExt: options.format };
}

/**
 * Voice-note preset: mono Opus in an Ogg container — the format messaging
 * apps commonly expect (32 kbps default).
 */
export function toVoiceNote(options: VoiceNoteOptions = {}): FfmpegPlan {
  requireOptions(options, 'toVoiceNote');
  const rawFormat = (options as { format?: unknown }).format;
  if (rawFormat !== undefined && rawFormat !== 'ogg') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `toVoiceNote always outputs ogg; unsupported format ${JSON.stringify(String(rawFormat))}.`,
    );
  }
  assertOptionalBoolean(options.mono, 'mono');
  if (options.mono === true && options.channels !== undefined && options.channels !== 1) {
    throw new ToolkitError('INVALID_INPUT', 'mono: true conflicts with channels !== 1.');
  }
  let applicationArg: OpusApplication | undefined;
  if (options.application !== undefined) {
    if (options.application === 'voip' || options.application === 'audio') {
      applicationArg = options.application;
    } else {
      throw new ToolkitError(
        'INVALID_INPUT',
        `application must be "voip" or "audio", got ${JSON.stringify(String(options.application))}.`,
        { details: { application: options.application } },
      );
    }
  }
  const args: string[] = ['-i', INPUT_TOKEN, '-vn', '-c:a', 'libopus'];
  args.push('-b:a', `${num(assertBitrateKbps(options.bitrateKbps ?? 32))}k`);
  if (options.channels !== undefined) {
    args.push('-ac', num(assertChannels(options.channels)));
  } else if (options.mono !== false) {
    args.push('-ac', '1');
  }
  if (options.sampleRateHz !== undefined) {
    args.push('-ar', num(assertOpusSampleRate(assertSampleRateHz(options.sampleRateHz))));
  }
  if (applicationArg !== undefined) {
    args.push('-application', applicationArg);
  }
  args.push(OUTPUT_TOKEN);
  // Voice notes use an Ogg container (Opus-in-Ogg).
  return { args, outputExt: 'ogg' };
}
