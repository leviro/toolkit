import { execFile, spawn, spawnSync } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  convertAudio,
  extractAudio,
  type FfmpegPlan,
  INPUT_TOKEN,
  OUTPUT_TOKEN,
  toVoiceNote,
  trimAudio,
} from '../src/index.js';

const execFileAsync = promisify(execFile);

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

async function runPlan(plan: FfmpegPlan, inputPath: string, outputPath: string): Promise<void> {
  const args = [
    '-hide_banner',
    '-nostdin',
    '-y',
    ...plan.args.map((a) => (a === INPUT_TOKEN ? inputPath : a === OUTPUT_TOKEN ? outputPath : a)),
  ];
  await execFileAsync('ffmpeg', args);
}

async function probeDurationAndStreams(filePath: string): Promise<{
  duration: number;
  streams: Array<{ codec_type?: string; codec_name?: string; channels?: number }>;
}> {
  const { stdout } = await execFileAsync('ffprobe', [
    '-v',
    'error',
    '-show_entries',
    'format=duration:stream=codec_type,codec_name,channels',
    '-of',
    'json',
    filePath,
  ]);
  const parsed = JSON.parse(stdout) as {
    format: { duration?: string };
    streams: Array<{ codec_type?: string; codec_name?: string; channels?: number }>;
  };
  return { duration: Number(parsed.format.duration), streams: parsed.streams };
}

function measureMaxVolumeDb(filePath: string): number {
  const res = spawnSync('ffmpeg', ['-i', filePath, '-af', 'volumedetect', '-f', 'null', '-'], {
    encoding: 'utf8',
  });
  const match = /max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/.exec(res.stderr ?? '');
  if (!match?.[1]) throw new Error(`volumedetect missing in stderr: ${res.stderr}`);
  return Number(match[1]);
}

describe.skipIf(!available && !requireRealFfmpeg)(
  'audio builders (real FFmpeg execution)',
  () => {
    let dir = '';
    let toneWindowWav = '';
    let sampleMp4 = '';

    beforeAll(async () => {
      if (!available) {
        throw new Error(
          'REQUIRE_REAL_FFMPEG is set, but no working "ffmpeg" binary was found on PATH.',
        );
      }
      dir = await mkdtemp(join(tmpdir(), 'leviro-audio-test-'));
      toneWindowWav = join(dir, 'tone-window.wav');
      sampleMp4 = join(dir, 'sample.mp4');

      // 0..2s silence, 2..5s 1000Hz tone, 5..8s silence — verifies exact trim boundaries.
      await execFileAsync('ffmpeg', [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'aevalsrc=if(between(t\\,2\\,5)\\,0.5*sin(2*PI*1000*t)\\,0):d=8:s=16000',
        toneWindowWav,
      ]);

      await execFileAsync('ffmpeg', [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=160x120:rate=10:duration=4',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=4',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-c:a',
        'aac',
        sampleMp4,
      ]);
    }, 120_000);

    afterAll(async () => {
      if (dir !== '') await rm(dir, { recursive: true, force: true }).catch(() => {});
    });

    it('trimAudio stream-copy with startSec > 0 and endSec trims the exact window', async () => {
      const toneOut = join(dir, 'trim-tone.wav');
      await runPlan(trimAudio({ startSec: 2, endSec: 5 }), toneWindowWav, toneOut);
      const toneInfo = await probeDurationAndStreams(toneOut);
      expect(toneInfo.duration).toBeGreaterThan(2.9);
      expect(toneInfo.duration).toBeLessThan(3.15);
      expect(measureMaxVolumeDb(toneOut)).toBeGreaterThan(-12);

      const silentStartOut = join(dir, 'trim-silent-start.wav');
      await runPlan(trimAudio({ startSec: 0, endSec: 1.5 }), toneWindowWav, silentStartOut);
      expect(measureMaxVolumeDb(silentStartOut)).toBeLessThan(-60);

      const silentEndOut = join(dir, 'trim-silent-end.wav');
      await runPlan(trimAudio({ startSec: 5.5, durationSec: 2 }), toneWindowWav, silentEndOut);
      expect(measureMaxVolumeDb(silentEndOut)).toBeLessThan(-60);
    }, 60_000);

    it('trimAudio re-encoding from MP4 drops video (-vn) across audio containers', async () => {
      for (const format of ['mp3', 'ogg', 'm4a'] as const) {
        const out = join(dir, `trim-reenc.${format}`);
        const plan = trimAudio({ startSec: 1, endSec: 3, format });
        await runPlan(plan, sampleMp4, out);
        const info = await probeDurationAndStreams(out);
        expect(info.duration).toBeGreaterThan(1.8);
        expect(info.duration).toBeLessThan(2.2);
        expect(info.streams.every((s) => s.codec_type === 'audio')).toBe(true);
      }
    }, 60_000);

    it('extractAudio and convertAudio succeed across supported formats', async () => {
      for (const format of [
        'mp3',
        'wav',
        'ogg',
        'opus',
        'flac',
        'aac',
        'm4a',
        'wma',
        'aiff',
      ] as const) {
        const extracted = join(dir, `extract.${format}`);
        await runPlan(extractAudio({ format }), sampleMp4, extracted);
        expect((await stat(extracted)).size).toBeGreaterThan(100);

        const converted = join(dir, `convert.${format}`);
        await runPlan(convertAudio({ format }), toneWindowWav, converted);
        expect((await stat(converted)).size).toBeGreaterThan(100);
      }
    }, 60_000);

    it('toVoiceNote produces mono Opus in an Ogg container', async () => {
      const out = join(dir, 'voice.ogg');
      await runPlan(toVoiceNote(), sampleMp4, out);
      const info = await probeDurationAndStreams(out);
      expect(info.streams).toHaveLength(1);
      expect(info.streams[0]?.codec_name).toBe('opus');
      expect(info.streams[0]?.channels).toBe(1);

      const voipOut = join(dir, 'voice-voip.ogg');
      await runPlan(toVoiceNote({ application: 'voip', sampleRateHz: 48000 }), sampleMp4, voipOut);
      const voipInfo = await probeDurationAndStreams(voipOut);
      expect(voipInfo.streams).toHaveLength(1);
      expect(voipInfo.streams[0]?.codec_name).toBe('opus');
      expect(voipInfo.streams[0]?.channels).toBe(1);
    }, 60_000);
  },
  180_000,
);
