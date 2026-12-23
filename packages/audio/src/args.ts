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
  /** Target format. Defaults to `mp3` (Toolbay's ExtractAudio default). */
  format?: string;
}

export interface ConvertAudioOptions extends EncodeOptions {
  /** Target format (whitelist key) — REQUIRED for conversion. */
  format: string;
}

export interface VoiceNoteOptions extends EncodeOptions {
  /**
   * Opus bitrate in kbps. Defaults to 32 — transparent for speech at a
   * fraction of the bytes, the voice-note trade Toolbay's WhatsApp-style
   * export makes. Override for music.
   */
  bitrateKbps?: number;
  /** Force mono. Defaults to true (voice notes are mono). */
  mono?: boolean;
}

function requireOptions(value: unknown, fn: string): asserts value is object {
  if (value === null || typeof value !== 'object') {
    throw new ToolkitError('INVALID_INPUT', `${fn} expects an options object.`);
  }
}

function encodeTail(options: EncodeOptions, codec: string): string[] {
  const args = ['-c:a', codec];
  if (options.bitrateKbps !== undefined) {
    args.push('-b:a', `${num(assertBitrateKbps(options.bitrateKbps))}k`);
  }
  if (options.sampleRateHz !== undefined) {
    args.push('-ar', num(assertSampleRateHz(options.sampleRateHz)));
  }
  if (options.channels !== undefined) {
    args.push('-ac', num(assertChannels(options.channels)));
  }
  return args;
}

/**
 * Trim audio. Default: stream copy (fast, no re-encode, frame-boundary
 * exact). Pass `format` to re-encode.
 *
 * Toolbay parity: `-ss` before `-i` (input seek) and `-to`/`-t` for the span
 * — the same argument order `AudioTrimmer.tsx` builds.
 */
export function trimAudio(options: TrimAudioOptions): FfmpegPlan {
  requireOptions(options, 'trimAudio');
  const startSec = assertSeconds(options.startSec, 'startSec');
  const hasEnd = options.endSec !== undefined;
  const hasDuration = options.durationSec !== undefined;
  if (hasEnd === hasDuration) {
    throw new ToolkitError('INVALID_INPUT', 'Provide exactly one of endSec or durationSec.');
  }
  const args: string[] = ['-i', INPUT_TOKEN];
  if (startSec > 0) args.push('-ss', num(startSec));
  if (hasEnd) {
    const endSec = assertSeconds(options.endSec, 'endSec');
    if (endSec <= startSec) {
      throw new ToolkitError('INVALID_INPUT', 'endSec must be greater than startSec.', {
        details: { startSec, endSec },
      });
    }
    args.push('-to', num(endSec));
  } else {
    args.push('-t', num(assertSeconds(options.durationSec, 'durationSec')));
  }

  if (options.format !== undefined || options.copy === false) {
    // An explicit format always goes through the whitelist — null and junk
    // fail instead of silently defaulting to mp3.
    const format = options.format === undefined ? 'mp3' : options.format;
    args.push(...encodeTail(options, codecFor(format)));
    args.push(OUTPUT_TOKEN);
    return { args, outputExt: format };
  }
  args.push('-c', 'copy', OUTPUT_TOKEN);
  return { args };
}

/**
 * Extract the audio track of a video (or any container) into a standalone
 * audio file. Toolbay parity: `-vn` drops the video, default target mp3.
 */
export function extractAudio(options: ExtractAudioOptions = {}): FfmpegPlan {
  requireOptions(options, 'extractAudio');
  // `undefined` means "not specified" → mp3 default; an explicit null (or any
  // junk) goes through the whitelist and fails, rather than silently defaulting.
  const format: string = options.format === undefined ? 'mp3' : options.format;
  const codec = codecFor(format);
  const args: string[] = ['-i', INPUT_TOKEN, '-vn'];
  args.push(...encodeTail(options, codec));
  args.push(OUTPUT_TOKEN);
  return { args, outputExt: format };
}

/**
 * Convert between audio formats. `format` is required — a conversion without
 * a target is a no-op the caller almost certainly mistyped.
 *
 * Toolbay parity: `-vn` (audio-only containers), `-c:a <codec>`, `-b:a Nk`
 * for lossy targets; wav is lossless (bitrate not applicable, and passing
 * one for wav is rejected rather than silently dropped — Toolbay's
 * AudioConverter ignored it).
 */
export function convertAudio(options: ConvertAudioOptions): FfmpegPlan {
  requireOptions(options, 'convertAudio');
  const codec = codecFor(options.format);
  if (
    options.bitrateKbps !== undefined &&
    (options.format === 'wav' || options.format === 'flac')
  ) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `${options.format} is lossless; bitrateKbps does not apply.`,
      { details: { format: options.format } },
    );
  }
  const args: string[] = ['-i', INPUT_TOKEN, '-vn'];
  args.push(...encodeTail(options, codec));
  args.push(OUTPUT_TOKEN);
  return { args, outputExt: options.format };
}

/**
 * Voice-note preset: mono Opus in an Ogg container — the format messaging
 * apps expect (the plan's `toVoiceNote`, Opus/OGG for Levix).
 *
 * Not a Toolbay port: Toolbay has no voice-note exporter; the preset
 * encodes the plan's requirement (Levix voice notes) as validated constants.
 */
export function toVoiceNote(options: VoiceNoteOptions = {}): FfmpegPlan {
  requireOptions(options, 'toVoiceNote');
  const args: string[] = ['-i', INPUT_TOKEN, '-vn', '-c:a', 'libopus'];
  args.push('-b:a', `${num(assertBitrateKbps(options.bitrateKbps ?? 32))}k`);
  if (options.channels !== undefined) {
    args.push('-ac', num(assertChannels(options.channels)));
  } else if (options.mono !== false) {
    args.push('-ac', '1');
  }
  if (options.sampleRateHz !== undefined) {
    args.push('-ar', num(assertSampleRateHz(options.sampleRateHz)));
  }
  args.push(OUTPUT_TOKEN);
  // Voice notes live in an Ogg container — Opus-in-MP4 is not a thing.
  return { args, outputExt: 'ogg' };
}
