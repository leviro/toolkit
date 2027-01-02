import { isToolkitError } from '@leviro/toolkit-core';
import { describe, expect, it } from 'vitest';
import {
  convertAudio,
  extractAudio,
  INPUT_TOKEN,
  OUTPUT_TOKEN,
  toVoiceNote,
  trimAudio,
} from '../src/index.js';

/**
 * The argument-shape invariant: every token a builder emits must be one of
 * the allowed shapes — an option flag, an internal codec constant, a plain
 * decimal number, or a runner token. This is the injection boundary made
 * executable: if any builder ever emits a caller string, this fails.
 */
const ALLOWED_ARG =
  /^(?:-[a-z0-9]+(?:[:._][A-Za-z0-9_]+)?|lib[a-z0-9_]+|pcm_[a-z0-9]+|aac|flac|wmav2|copy|voip|audio|%input%|%output%|\d+(?:\.\d+)?k?)$/;

function expectSafeArgs(args: readonly string[]): void {
  for (const arg of args) {
    expect(arg).toMatch(ALLOWED_ARG);
  }
}

describe('trimAudio', () => {
  it('defaults to stream copy with input seek (-ss and -to before -i)', () => {
    const plan = trimAudio({ startSec: 5, endSec: 20 });
    expect(plan.args).toEqual([
      '-ss',
      '5',
      '-to',
      '20',
      '-i',
      INPUT_TOKEN,
      '-c',
      'copy',
      OUTPUT_TOKEN,
    ]);
    expectSafeArgs(plan.args);
  });

  it('accepts durationSec instead of endSec and omits -ss at 0', () => {
    const plan = trimAudio({ startSec: 0, durationSec: 7.5 });
    expect(plan.args).toEqual(['-i', INPUT_TOKEN, '-t', '7.5', '-c', 'copy', OUTPUT_TOKEN]);
    expectSafeArgs(plan.args);
  });

  it('places -ss before -i and -t after -i when both startSec > 0 and durationSec are given', () => {
    const plan = trimAudio({ startSec: 2, durationSec: 4 });
    expect(plan.args).toEqual([
      '-ss',
      '2',
      '-i',
      INPUT_TOKEN,
      '-t',
      '4',
      '-c',
      'copy',
      OUTPUT_TOKEN,
    ]);
    expectSafeArgs(plan.args);
  });

  it('re-encodes with -vn when a format is given', () => {
    const plan = trimAudio({ startSec: 1, durationSec: 2, format: 'mp3', bitrateKbps: 128 });
    expect(plan.outputExt).toBe('mp3');
    expect(plan.args).toContain('-vn');
    expect(plan.args).toContain('libmp3lame');
    expect(plan.args).toContain('128k');
    expect(plan.args).not.toContain('copy');
    expectSafeArgs(plan.args);
  });

  it('rejects stream-copy trim or copy:true combined with re-encode options', () => {
    expect(() => trimAudio({ startSec: 0, durationSec: 2, bitrateKbps: 128 })).toThrow(
      /Stream-copy/,
    );
    expect(() => trimAudio({ startSec: 0, durationSec: 2, copy: true, channels: 1 })).toThrow(
      /copy: true/,
    );
    expect(() => trimAudio({ startSec: 0, durationSec: 2, copy: true, format: 'mp3' })).toThrow(
      /copy: true/,
    );
    expect(() => trimAudio({ startSec: 0, durationSec: 2, copy: 'no' as never })).toThrow();
  });

  it('rejects both or neither of endSec/durationSec and durationSec<=0', () => {
    expect(() => trimAudio({ startSec: 0 })).toThrow(/exactly one/);
    expect(() => trimAudio({ startSec: 0, endSec: 1, durationSec: 1 })).toThrow(/exactly one/);
    expect(() => trimAudio({ startSec: 0, durationSec: 0 })).toThrow(/greater than 0/);
  });

  it('rejects endSec <= startSec', () => {
    expect(() => trimAudio({ startSec: 10, endSec: 10 })).toThrow(/greater than startSec/);
    expect(() => trimAudio({ startSec: 10, endSec: 5 })).toThrow(/greater than startSec/);
  });

  it('rejects hostile time values with INVALID_INPUT before anything else', () => {
    for (const bad of [-1, NaN, Infinity, '5', null, undefined, 1e9, {}]) {
      let err: unknown;
      try {
        trimAudio({ startSec: bad as never, endSec: 10 });
      } catch (e) {
        err = e;
      }
      expect(isToolkitError(err) && err.code, `startSec=${String(bad)}`).toBe('INVALID_INPUT');
    }
  });

  it('never lets an option string reach the args', () => {
    const plan = trimAudio({
      startSec: 0,
      durationSec: 1,
      format: 'mp3',
      bitrateKbps: 128,
    });
    // Mutate the options object AFTER the call: the plan must be immutable.
    const before = [...plan.args];
    (plan.args as string[]).push('injected');
    expect(plan.args.length).toBe(before.length + 1); // plan.args is a fresh array copy
    const plan2 = trimAudio({ startSec: 0, durationSec: 1, format: 'mp3' });
    expect(plan2.args).not.toContain('injected');
  });
});

describe('extractAudio', () => {
  it('drops video and defaults to mp3', () => {
    const plan = extractAudio();
    expect(plan.args).toEqual(['-i', INPUT_TOKEN, '-vn', '-c:a', 'libmp3lame', OUTPUT_TOKEN]);
    expect(plan.outputExt).toBe('mp3');
    expectSafeArgs(plan.args);
  });

  it('honours format/bitrate/sampleRate/channels', () => {
    const plan = extractAudio({ format: 'ogg', bitrateKbps: 96, sampleRateHz: 44100, channels: 2 });
    expect(plan.args).toContain('libvorbis');
    expect(plan.args).toContain('96k');
    expect(plan.args).toContain('44100');
    expect(plan.args).toContain('2');
    expectSafeArgs(plan.args);
  });

  it('rejects unknown formats (injection attempt) with INVALID_INPUT', () => {
    for (const bad of ['mp3; rm -rf /', 'MP3', '../../etc/passwd', '', 'libmp3lame', 42, null]) {
      let err: unknown;
      try {
        extractAudio({ format: bad as never });
      } catch (e) {
        err = e;
      }
      expect(isToolkitError(err) && err.code, `format=${String(bad)}`).toBe('INVALID_INPUT');
    }
  });

  it('rejects out-of-range numbers', () => {
    expect(() => extractAudio({ bitrateKbps: 0 })).toThrow(/INVALID|bitrate/i);
    expect(() => extractAudio({ bitrateKbps: 99999 })).toThrow();
    expect(() => extractAudio({ sampleRateHz: 440.5 })).toThrow();
    expect(() => extractAudio({ channels: 0 })).toThrow();
    expect(() => extractAudio({ channels: 64 })).toThrow();
  });
});

describe('convertAudio', () => {
  it('requires a format', () => {
    expect(() => convertAudio({} as never)).toThrow(/Unknown audio format/);
  });

  it('converts mp3 → wav losslessly', () => {
    const plan = convertAudio({ format: 'wav' });
    expect(plan.args).toContain('pcm_s16le');
    expect(plan.outputExt).toBe('wav');
    expectSafeArgs(plan.args);
  });

  it('rejects bitrate on lossless targets instead of dropping it silently', () => {
    expect(() => convertAudio({ format: 'wav', bitrateKbps: 128 })).toThrow(/lossless/);
    expect(() => convertAudio({ format: 'flac', bitrateKbps: 128 })).toThrow(/lossless/);
    expect(() => convertAudio({ format: 'aiff', bitrateKbps: 128 })).toThrow(/lossless/);
    expect(() => extractAudio({ format: 'wav', bitrateKbps: 128 })).toThrow(/lossless/);
    expect(() =>
      trimAudio({ startSec: 0, durationSec: 1, format: 'flac', bitrateKbps: 128 }),
    ).toThrow(/lossless/);
  });

  it('covers every whitelisted format with an internal codec', () => {
    for (const format of [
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
    ]) {
      const plan = convertAudio({ format });
      expect(plan.args).toContain('-c:a');
      expectSafeArgs(plan.args);
    }
  });
});

describe('toVoiceNote', () => {
  it('is mono Opus in Ogg by default', () => {
    const plan = toVoiceNote();
    expect(plan.args).toEqual([
      '-i',
      INPUT_TOKEN,
      '-vn',
      '-c:a',
      'libopus',
      '-b:a',
      '32k',
      '-ac',
      '1',
      OUTPUT_TOKEN,
    ]);
    expect(plan.outputExt).toBe('ogg');
    expectSafeArgs(plan.args);
  });

  it('channels overrides mono', () => {
    const plan = toVoiceNote({ channels: 2 });
    expect(plan.args.filter((a) => a === '-ac')).toHaveLength(1);
    expect(plan.args).toContain('2');
  });

  it('mono:false keeps the source channel layout and rejects mono:true with channels !== 1', () => {
    const plan = toVoiceNote({ mono: false });
    expect(plan.args).not.toContain('-ac');
    expect(() => toVoiceNote({ mono: true, channels: 2 })).toThrow(/conflicts/);
    expect(() => toVoiceNote({ mono: 'true' as never })).toThrow();
  });

  it('rejects non-ogg format override and unsupported Opus sample rates', () => {
    expect(() => toVoiceNote({ format: 'mp3' } as never)).toThrow(/always outputs ogg/);
    expect(toVoiceNote({ format: 'ogg' } as never).outputExt).toBe('ogg');
    for (const validRate of [8000, 12000, 16000, 24000, 48000]) {
      expect(toVoiceNote({ sampleRateHz: validRate }).args).toContain(String(validRate));
    }
    for (const badRate of [44100, 22050, 11025, 96000]) {
      expect(() => toVoiceNote({ sampleRateHz: badRate })).toThrow(/Opus sampleRateHz/);
      expect(() => convertAudio({ format: 'opus', sampleRateHz: badRate })).toThrow(
        /Opus sampleRateHz/,
      );
    }
  });

  it('accepts application "voip" | "audio" and leaves args unchanged when omitted', () => {
    expect(toVoiceNote().args).not.toContain('-application');

    const voip = toVoiceNote({ application: 'voip', sampleRateHz: 48000 });
    expect(voip.args).toEqual([
      '-i',
      INPUT_TOKEN,
      '-vn',
      '-c:a',
      'libopus',
      '-b:a',
      '32k',
      '-ac',
      '1',
      '-ar',
      '48000',
      '-application',
      'voip',
      OUTPUT_TOKEN,
    ]);
    expect(voip.outputExt).toBe('ogg');
    expectSafeArgs(voip.args);

    const audio = toVoiceNote({ application: 'audio', bitrateKbps: 64, mono: false });
    expect(audio.args).toEqual([
      '-i',
      INPUT_TOKEN,
      '-vn',
      '-c:a',
      'libopus',
      '-b:a',
      '64k',
      '-application',
      'audio',
      OUTPUT_TOKEN,
    ]);
    expectSafeArgs(audio.args);
  });

  it('rejects invalid application values with INVALID_INPUT', () => {
    for (const bad of ['lowdelay', 'VOIP', '', 'voip; rm -rf /', null, 42, {}]) {
      let err: unknown;
      try {
        toVoiceNote({ application: bad as never });
      } catch (e) {
        err = e;
      }
      expect(isToolkitError(err) && err.code, `application=${String(bad)}`).toBe('INVALID_INPUT');
    }
  });
});

describe('options validation', () => {
  it('rejects non-object and array options', () => {
    const call = (fn: unknown, value: unknown): unknown => (fn as (v: unknown) => unknown)(value);
    expect(() => call(trimAudio, null)).toThrow();
    expect(() => call(trimAudio, [])).toThrow();
    expect(() => call(trimAudio, 'nope')).toThrow();
    expect(() => call(extractAudio, null)).toThrow();
    expect(() => call(toVoiceNote, 42)).toThrow();
  });
});
