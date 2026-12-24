import { isToolkitError } from '@leviro/toolkit-core';
import { describe, expect, it } from 'vitest';
import { convertVideo, INPUT_TOKEN, muteVideo, OUTPUT_TOKEN, trimVideo } from '../src/index.js';

/** The injection-boundary invariant, same shape check as toolkit-audio. */
const ALLOWED_ARG =
  /^(?:-[a-z0-9]+(?:[-:._][A-Za-z0-9_-]+)?|lib[a-z0-9][a-z0-9_-]*|aac|copy|veryfast|\+faststart|scale=-2:'min\(\d+,ih\)'|%input%|%output%|\d+(?:\.\d+)?k?)$/;

function expectSafeArgs(args: readonly string[]): void {
  for (const arg of args) {
    expect(arg).toMatch(ALLOWED_ARG);
  }
}

describe('muteVideo', () => {
  it('stream-copies the video and drops the audio', () => {
    const plan = muteVideo();
    expect(plan.args).toEqual(['-i', INPUT_TOKEN, '-an', '-c:v', 'copy', OUTPUT_TOKEN]);
    expectSafeArgs(plan.args);
  });

  it('rejects copy:false and invalid options', () => {
    expect(() => muteVideo({ copy: false })).toThrow(/copy: false/);
    expect(() => muteVideo({ copy: 'yes' as never })).toThrow();
    expect(() => muteVideo([] as never)).toThrow();
  });
});

describe('trimVideo', () => {
  it('re-encodes by default using input seek (-ss and -to before -i)', () => {
    const plan = trimVideo({ startSec: 2, endSec: 10 });
    expect(plan.args).toEqual([
      '-ss',
      '2',
      '-to',
      '10',
      '-i',
      INPUT_TOKEN,
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '26',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-movflags',
      '+faststart',
      OUTPUT_TOKEN,
    ]);
    expect(plan.outputExt).toBe('mp4');
    expectSafeArgs(plan.args);
  });

  it('places -ss before -i and -t after -i when durationSec is given', () => {
    const plan = trimVideo({ startSec: 1.5, durationSec: 3.5 });
    expect(plan.args.slice(0, 6)).toEqual(['-ss', '1.5', '-i', INPUT_TOKEN, '-t', '3.5']);
    expectSafeArgs(plan.args);
  });

  it('omits -ss when startSec is 0', () => {
    const plan = trimVideo({ startSec: 0, endSec: 5, copy: true });
    expect(plan.args).toEqual(['-to', '5', '-i', INPUT_TOKEN, '-c', 'copy', OUTPUT_TOKEN]);
  });

  it('copy:true skips the re-encode and rejects conflicting re-encode options', () => {
    const plan = trimVideo({ startSec: 0, durationSec: 5, copy: true });
    expect(plan.args).toContain('copy');
    expect(plan.args).not.toContain('libx264');
    expect(() => trimVideo({ startSec: 0, durationSec: 5, copy: true, format: 'webm' })).toThrow(
      /copy: true/,
    );
    expect(() => trimVideo({ startSec: 0, durationSec: 5, copy: true, quality: 'high' })).toThrow(
      /copy: true/,
    );
    expect(() => trimVideo({ startSec: 0, durationSec: 5, copy: true, maxHeightPx: 720 })).toThrow(
      /copy: true/,
    );
  });

  it('quality maps to the CRF tables', () => {
    expect(
      trimVideo({ startSec: 0, durationSec: 1, format: 'mp4', quality: 'high' }).args,
    ).toContain('20');
    expect(
      trimVideo({ startSec: 0, durationSec: 1, format: 'mp4', quality: 'low' }).args,
    ).toContain('32');
    const webm = trimVideo({ startSec: 0, durationSec: 1, format: 'webm', quality: 'high' });
    expect(webm.args).toContain('libvpx-vp9');
    expect(webm.args).toContain('28');
    expect(webm.outputExt).toBe('webm');
    expectSafeArgs(webm.args);
  });

  it('rejects hostile time values', () => {
    for (const bad of [-1, NaN, Infinity, '2', null, 1e9]) {
      let err: unknown;
      try {
        trimVideo({ startSec: bad as never, endSec: 5 });
      } catch (e) {
        err = e;
      }
      expect(isToolkitError(err) && err.code, `startSec=${String(bad)}`).toBe('INVALID_INPUT');
    }
  });

  it('rejects both/neither of endSec/durationSec, endSec<=startSec, and durationSec<=0', () => {
    expect(() => trimVideo({ startSec: 0 })).toThrow(/exactly one/);
    expect(() => trimVideo({ startSec: 5, endSec: 5 })).toThrow(/greater than/);
    expect(() => trimVideo({ startSec: 0, durationSec: 0 })).toThrow(/greater than 0/);
  });
});

describe('convertVideo', () => {
  it('requires a whitelisted format', () => {
    for (const bad of ['avi', 'MP4', 'mp4; rm -rf /', '../../x', '', null, 42]) {
      let err: unknown;
      try {
        convertVideo({ format: bad as never });
      } catch (e) {
        err = e;
      }
      expect(isToolkitError(err) && err.code, `format=${String(bad)}`).toBe('INVALID_INPUT');
    }
  });

  it('mp4 flow (veryfast + CRF + aac + faststart)', () => {
    const plan = convertVideo({ format: 'mp4', quality: 'medium' });
    expect(plan.args).toEqual([
      '-i',
      INPUT_TOKEN,
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '26',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-movflags',
      '+faststart',
      OUTPUT_TOKEN,
    ]);
    expectSafeArgs(plan.args);
  });

  it('webm flow (vp9 CRF mode + cpu-used + row-mt + opus 96k)', () => {
    const plan = convertVideo({ format: 'webm' });
    expect(plan.args).toEqual([
      '-i',
      INPUT_TOKEN,
      '-c:v',
      'libvpx-vp9',
      '-b:v',
      '0',
      '-crf',
      '34',
      '-cpu-used',
      '5',
      '-row-mt',
      '1',
      '-c:a',
      'libopus',
      '-b:a',
      '96k',
      OUTPUT_TOKEN,
    ]);
    expectSafeArgs(plan.args);
  });

  it('maxHeightPx builds the scale filter from a validated integer only', () => {
    const plan = convertVideo({ format: 'mp4', maxHeightPx: 720 });
    expect(plan.args).toContain("scale=-2:'min(720,ih)'");
    expectSafeArgs(plan.args);
    for (const bad of [0, 143, 4321, 720.5, NaN, '720', null]) {
      expect(() => convertVideo({ format: 'mp4', maxHeightPx: bad as never })).toThrow();
    }
  });

  it('videoBitrateKbps switches to ABR mode; audio bitrate overrides the default', () => {
    const plan = convertVideo({ format: 'webm', videoBitrateKbps: 800, audioBitrateKbps: 128 });
    expect(plan.args).toContain('800k');
    expect(plan.args).not.toContain('0'); // no CRF-mode -b:v 0
    expect(plan.args).toContain('128k');
    expect(() => convertVideo({ format: 'mp4', videoBitrateKbps: 4 })).toThrow();
    expect(() => convertVideo({ format: 'mp4', audioBitrateKbps: 99999 })).toThrow();
  });

  it('rejects unknown quality', () => {
    expect(() => convertVideo({ format: 'mp4', quality: 'ultra' })).toThrow(/Unknown quality/);
  });
});
