import { execFile, spawn } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { isToolkitError } from '@leviro/toolkit-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { convertVideo, muteVideo, trimVideo } from '../src/index.js';
import { createNodeFfmpegRunner } from '../src/node-ffmpeg.js';

const execFileAsync = promisify(execFile);

/**
 * REAL-ENGINE tests. These spawn the FFmpeg binary that exists on the machine
 * (never bundled, never downloaded) and run actual transcodes through
 * createNodeFfmpegRunner. When REQUIRE_REAL_FFMPEG=1 (or REQUIRE_REAL_ENGINES=1),
 * a missing binary fails loudly instead of silently skipping.
 */
async function ffmpegAvailable(): Promise<boolean> {
  return await new Promise((resolve) => {
    try {
      const child = spawn('ffmpeg', ['-version'], { stdio: 'ignore' });
      child.on('error', () => resolve(false));
      child.on('close', (code) => resolve(code === 0));
    } catch {
      resolve(false);
    }
  });
}

const requireRealFfmpeg =
  process.env.REQUIRE_REAL_FFMPEG === '1' ||
  process.env.REQUIRE_REAL_FFMPEG === 'true' ||
  process.env.REQUIRE_REAL_ENGINES === '1' ||
  process.env.REQUIRE_REAL_ENGINES === 'true';

const available = await ffmpegAvailable();

interface ProbeInfo {
  format: { duration?: string; format_name?: string };
  streams: Array<{ codec_type?: string; codec_name?: string; height?: number; channels?: number }>;
}

async function probeBytes(dir: string, name: string, bytes: Uint8Array): Promise<ProbeInfo> {
  const filePath = join(dir, name);
  await writeFile(filePath, bytes);
  const { stdout } = await execFileAsync('ffprobe', [
    '-v',
    'error',
    '-show_entries',
    'format=duration,format_name:stream=codec_type,codec_name,height,channels',
    '-of',
    'json',
    filePath,
  ]);
  return JSON.parse(stdout) as ProbeInfo;
}

describe.skipIf(!available && !requireRealFfmpeg)(
  'node-ffmpeg runner (real engine)',
  () => {
    let dir = '';
    let smallClip: Uint8Array;
    let longClip: Uint8Array;
    let tone10Wav: Uint8Array;

    beforeAll(async () => {
      if (!available) {
        throw new Error(
          'REQUIRE_REAL_FFMPEG is set, but no working "ffmpeg" binary was found on PATH.',
        );
      }
      dir = await mkdtemp(join(tmpdir(), 'leviro-video-test-'));
      // 6s 320x240 with an audio track — cheap to generate, slow enough for
      // progress events and trim duration checks.
      await execFileAsync('ffmpeg', [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=320x240:rate=15:duration=6',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=6',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-c:a',
        'aac',
        join(dir, 'small.mp4'),
      ]);
      // 60s 720p — VP9 encoding of this is guaranteed to run far longer than
      // the cancellation tests' budgets, which is what makes those deterministic.
      await execFileAsync('ffmpeg', [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=1280x720:rate=30:duration=60',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        join(dir, 'long.mp4'),
      ]);
      await execFileAsync('ffmpeg', [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=10',
        join(dir, 'tone10.wav'),
      ]);
      smallClip = new Uint8Array(await readFile(join(dir, 'small.mp4')));
      longClip = new Uint8Array(await readFile(join(dir, 'long.mp4')));
      tone10Wav = new Uint8Array(await readFile(join(dir, 'tone10.wav')));
    }, 120_000);

    afterAll(async () => {
      if (dir !== '') await rm(dir, { recursive: true, force: true }).catch(() => {});
    });

    const runner = createNodeFfmpegRunner();

    it('mutes a video (stream copy) and strips the audio stream', async () => {
      const out = await runner.run({ plan: muteVideo(), input: smallClip, inputExt: 'mp4' });
      expect(out.byteLength).toBeGreaterThan(1024);
      expect(Buffer.from(out.slice(4, 8)).toString()).toBe('ftyp');
      const info = await probeBytes(dir, 'muted.mp4', out);
      expect(info.streams.some((s) => s.codec_type === 'video')).toBe(true);
      expect(info.streams.some((s) => s.codec_type === 'audio')).toBe(false);
    }, 60_000);

    it('trims with startSec > 0 and endSec accurately using input seek', async () => {
      const out = await runner.run({
        plan: trimVideo({ startSec: 1.5, endSec: 4 }),
        input: smallClip,
        inputExt: 'mp4',
      });
      const info = await probeBytes(dir, 'trim-end.mp4', out);
      const duration = Number(info.format.duration);
      expect(duration).toBeGreaterThan(2.3);
      expect(duration).toBeLessThan(2.7);
    }, 60_000);

    it('trims with startSec > 0 and durationSec accurately', async () => {
      const out = await runner.run({
        plan: trimVideo({ startSec: 1, durationSec: 2.5 }),
        input: smallClip,
        inputExt: 'mp4',
      });
      const info = await probeBytes(dir, 'trim-dur.mp4', out);
      const duration = Number(info.format.duration);
      expect(duration).toBeGreaterThan(2.3);
      expect(duration).toBeLessThan(2.7);
    }, 60_000);

    it('trims with stream copy (copy: true)', async () => {
      const out = await runner.run({
        plan: trimVideo({ startSec: 0, durationSec: 3, copy: true }),
        input: smallClip,
        inputExt: 'mp4',
      });
      expect(Buffer.from(out.slice(4, 8)).toString()).toBe('ftyp');
      const info = await probeBytes(dir, 'trim-copy.mp4', out);
      expect(Number(info.format.duration)).toBeGreaterThan(2.5);
    }, 60_000);

    it('converts to webm with maxHeightPx downscale', async () => {
      const out = await runner.run({
        plan: convertVideo({ format: 'webm', quality: 'low', maxHeightPx: 144 }),
        input: smallClip,
        inputExt: 'mp4',
      });
      // EBML magic bytes
      expect(Array.from(out.slice(0, 4))).toEqual([0x1a, 0x45, 0xdf, 0xa3]);
      const info = await probeBytes(dir, 'converted.webm', out);
      const video = info.streams.find((s) => s.codec_type === 'video');
      const audio = info.streams.find((s) => s.codec_type === 'audio');
      expect(video?.codec_name).toBe('vp9');
      expect(video?.height).toBe(144);
      expect(audio?.codec_name).toBe('opus');
    }, 60_000);

    it('executes audio extraction and voice-note plans through node-ffmpeg', async () => {
      const mp3Out = await runner.run({
        plan: {
          args: ['-i', '%input%', '-vn', '-c:a', 'libmp3lame', '-b:a', '128k', '%output%'],
          outputExt: 'mp3',
        },
        input: smallClip,
        inputExt: 'mp4',
      });
      const mp3Info = await probeBytes(dir, 'extracted.mp3', mp3Out);
      expect(mp3Info.streams.every((s) => s.codec_type === 'audio')).toBe(true);
      expect(mp3Info.streams[0]?.codec_name).toBe('mp3');

      const voiceOut = await runner.run({
        plan: {
          args: ['-i', '%input%', '-vn', '-c:a', 'libopus', '-b:a', '32k', '-ac', '1', '%output%'],
          outputExt: 'ogg',
        },
        input: smallClip,
        inputExt: 'mp4',
      });
      const voiceInfo = await probeBytes(dir, 'voice.ogg', voiceOut);
      expect(voiceInfo.streams[0]?.codec_name).toBe('opus');
      expect(voiceInfo.streams[0]?.channels).toBe(1);
    }, 60_000);

    it('emits progress events from -progress pipe:1', async () => {
      const events: Array<{ phase: string; completed?: number }> = [];
      await runner.run({
        plan: trimVideo({ startSec: 0, durationSec: 6 }),
        input: smallClip,
        inputExt: 'mp4',
        onProgress: (event) => {
          events.push(event as { phase: string; completed?: number });
        },
      });
      expect(events.length).toBeGreaterThan(0);
      for (const e of events) {
        expect(e.phase).toBe('process');
        expect(typeof e.completed).toBe('number');
        expect(Number.isFinite(e.completed)).toBe(true);
        expect(e.completed).toBeGreaterThanOrEqual(0);
      }
    }, 60_000);

    it('rejects inputs over the cap before writing anything', async () => {
      await expect(
        runner.run({
          plan: muteVideo(),
          input: smallClip,
          inputExt: 'mp4',
          limits: { maxInputBytes: 16 },
        }),
      ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
    });

    it('rejects outputs over the cap (including at exact -fs flush boundaries)', async () => {
      await expect(
        runner.run({
          plan: muteVideo(),
          input: smallClip,
          inputExt: 'mp4',
          limits: { maxOutputBytes: 64 },
        }),
      ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });

      // Regression for H1: FFmpeg `-fs 16462` on 10s WAV stops at exact 16462 bytes;
      // runner passes `-fs (maxOutputBytes + 1)` so it never returns a truncated 16462B file.
      await expect(
        runner.run({
          plan: { args: ['-i', '%input%', '-c:a', 'pcm_s16le', '%output%'], outputExt: 'wav' },
          input: tone10Wav,
          inputExt: 'wav',
          limits: { maxOutputBytes: 16462 },
        }),
      ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
    }, 60_000);

    it('rejects hostile extensions without spawning (path traversal)', async () => {
      for (const bad of ['../../evil', 'mp4/shell', 'a.b', 'toolong', '', null]) {
        let err: unknown;
        try {
          await runner.run({ plan: muteVideo(), input: smallClip, inputExt: bad as never });
        } catch (e) {
          err = e;
        }
        expect(isToolkitError(err) && err.code, `inputExt=${String(bad)}`).toBe('INVALID_INPUT');
      }
    });

    it('maps a missing binary to ENGINE_MISSING', async () => {
      const broken = createNodeFfmpegRunner({ ffmpegPath: '/nonexistent/ffmpeg-xyz' });
      let err: unknown;
      try {
        await broken.run({ plan: muteVideo(), input: smallClip, inputExt: 'mp4' });
      } catch (e) {
        err = e;
      }
      expect(isToolkitError(err)).toBe(true);
      expect((err as { code: string }).code).toBe('ENGINE_MISSING');
    });

    it('maps a failing transcode to PROCESSING_FAILED with a sanitized stderr tail', async () => {
      const garbage = new Uint8Array([0x00, 0x01, 0x02, 0x03]);
      let err: unknown;
      try {
        await runner.run({
          plan: { args: ['-i', '%input%', '-c', 'copy', '%output%'] },
          input: garbage,
          inputExt: 'mp4',
        });
      } catch (e) {
        err = e;
      }
      expect(isToolkitError(err)).toBe(true);
      expect((err as { code: string }).code).toBe('PROCESSING_FAILED');
    });

    it('ABORTED: cancelling mid-transcode kills the child and removes temp dir', async () => {
      const before = new Set(
        (await readdir(tmpdir())).filter((n) => n.startsWith('leviro-media-')),
      );
      const controller = new AbortController();
      const runPromise = runner.run({
        plan: convertVideo({ format: 'webm' }),
        input: longClip,
        inputExt: 'mp4',
        signal: controller.signal,
      });
      setTimeout(() => controller.abort(), 400);
      let err: unknown;
      try {
        await runPromise;
      } catch (e) {
        err = e;
      }
      expect(isToolkitError(err)).toBe(true);
      expect((err as { code: string }).code).toBe('ABORTED');

      const after = (await readdir(tmpdir())).filter((n) => n.startsWith('leviro-media-'));
      expect(after.filter((n) => !before.has(n))).toEqual([]);
    }, 60_000);

    it('TIMEOUT: an expired budget maps to TIMEOUT, not ABORTED', async () => {
      let err: unknown;
      try {
        await runner.run({
          plan: convertVideo({ format: 'webm' }),
          input: longClip,
          inputExt: 'mp4',
          timeoutMs: 400,
        });
      } catch (e) {
        err = e;
      }
      expect(isToolkitError(err)).toBe(true);
      expect((err as { code: string }).code).toBe('TIMEOUT');
    }, 60_000);

    it('pre-aborted signal never spawns', async () => {
      const controller = new AbortController();
      controller.abort();
      let err: unknown;
      try {
        await runner.run({
          plan: muteVideo(),
          input: smallClip,
          inputExt: 'mp4',
          signal: controller.signal,
        });
      } catch (e) {
        err = e;
      }
      expect(isToolkitError(err) && err.code).toBe('ABORTED');
    });
  },
  180_000,
);
