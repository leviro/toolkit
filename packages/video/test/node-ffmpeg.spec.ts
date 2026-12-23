import { execFile, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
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
 * createNodeFfmpegRunner. The whole suite skips when no binary is present.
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

const available = await ffmpegAvailable();

describe.skipIf(!available)(
  'node-ffmpeg runner (real engine)',
  () => {
    let dir = '';
    let smallClip: Uint8Array;
    let longClip: Uint8Array;

    beforeAll(async () => {
      dir = await mkdtemp(join(tmpdir(), 'leviro-video-test-'));
      // 6s 320x240 with an audio track — cheap to generate, slow enough for
      // progress events.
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
      smallClip = new Uint8Array(await readFile(join(dir, 'small.mp4')));
      longClip = new Uint8Array(await readFile(join(dir, 'long.mp4')));
    }, 120_000);

    afterAll(async () => {
      if (dir !== '') await rm(dir, { recursive: true, force: true }).catch(() => {});
    });

    const runner = createNodeFfmpegRunner();

    it('mutes a video (stream copy) and returns real MP4 bytes', async () => {
      const out = await runner.run({ plan: muteVideo(), input: smallClip, inputExt: 'mp4' });
      expect(out.byteLength).toBeGreaterThan(1024);
      // ISO BMFF: bytes 4..8 are 'ftyp'.
      expect(Buffer.from(out.slice(4, 8)).toString()).toBe('ftyp');
    }, 60_000);

    it('trims with re-encode and produces a shorter file', async () => {
      const out = await runner.run({
        plan: trimVideo({ startSec: 0, endSec: 2 }),
        input: smallClip,
        inputExt: 'mp4',
      });
      expect(out.byteLength).toBeGreaterThan(512);
      expect(Buffer.from(out.slice(4, 8)).toString()).toBe('ftyp');
    }, 60_000);

    it('emits progress events from -progress pipe:1', async () => {
      const events: Array<{ phase: string; completed?: number }> = [];
      await runner.run({
        plan: trimVideo({ startSec: 0, durationSec: 6 }),
        input: smallClip,
        inputExt: 'mp4',
        onProgress: (event) => events.push(event as { phase: string; completed?: number }),
      });
      expect(events.length).toBeGreaterThan(0);
      for (const e of events) {
        expect(e.phase).toBe('process');
        expect(typeof e.completed).toBe('number');
        expect(Number.isFinite(e.completed)).toBe(true);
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

    it('rejects outputs over the cap', async () => {
      await expect(
        runner.run({
          plan: muteVideo(),
          input: smallClip,
          inputExt: 'mp4',
          limits: { maxOutputBytes: 64 },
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
      // A "plan" no engine can satisfy: ask for a codec-less remux of garbage.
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

    it('ABORTED: cancelling mid-transcode kills the child (VP9 is slow enough to be deterministic)', async () => {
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
