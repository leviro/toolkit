import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { muteVideo, trimVideo } from '../src/index.js';
import { createNodeFfmpegRunner } from '../src/node-ffmpeg.js';

const input = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);

async function writeFakeEngine(dir: string, name: string, body: string): Promise<string> {
  const scriptPath = join(dir, name);
  await writeFile(scriptPath, `#!${process.execPath}\n${body}\n`, { mode: 0o755 });
  await chmod(scriptPath, 0o755);
  return scriptPath;
}

describe('node-ffmpeg runner (contract & edge cases)', () => {
  let workDir = '';

  beforeAll(async () => {
    workDir = await mkdtemp(join(tmpdir(), 'node-ffmpeg-unit-'));
  });

  afterAll(async () => {
    if (workDir !== '') await rm(workDir, { recursive: true, force: true }).catch(() => {});
  });

  it('validates constructor options, defaults, run options, and malformed plans before spawning', () => {
    expect(() => createNodeFfmpegRunner(null as never)).toThrow(/plain object/);
    expect(() => createNodeFfmpegRunner([] as never)).toThrow(/plain object/);
    expect(() => createNodeFfmpegRunner({ ffmpegPath: '' })).toThrow(/ffmpegPath/);
    expect(() => createNodeFfmpegRunner({ ffmpegPath: '   ' })).toThrow(/ffmpegPath/);
    expect(() => createNodeFfmpegRunner({ ffmpegPath: 'ffmpeg\0' })).toThrow(/ffmpegPath/);
    expect(() => createNodeFfmpegRunner({ killGraceMs: -1 })).toThrow(/killGraceMs/);
    expect(() => createNodeFfmpegRunner({ killGraceMs: 1.5 })).toThrow(/killGraceMs/);
    expect(() => createNodeFfmpegRunner({ killGraceMs: Number.NaN })).toThrow(/killGraceMs/);
    expect(() => createNodeFfmpegRunner({ defaults: null as never })).toThrow(/defaults/);
    expect(() => createNodeFfmpegRunner({ defaults: { maxInputBytes: 0 } })).toThrow(
      /positive safe integer/,
    );
    expect(() => createNodeFfmpegRunner({ defaults: { maxOutputBytes: -10 } })).toThrow(
      /positive safe integer/,
    );
    expect(() => createNodeFfmpegRunner({ defaults: { timeoutMs: 1.2 } })).toThrow(
      /positive safe integer/,
    );
  });

  it('rejects malformed plans, invalid limits, invalid onProgress, and conflicting outputExt', async () => {
    const runner = createNodeFfmpegRunner({ ffmpegPath: '/nonexistent/ffmpeg' });
    for (const badPlan of [
      null,
      [],
      { args: [] },
      { args: ['-version'] },
      { args: ['-i', '%input%'] },
      { args: ['%input%', '%output%'] },
      { args: ['-i', '%input%', '-i', '%input%', '%output%'] },
      { args: ['-i', '/etc/passwd', '-i', '%input%', '%output%'] },
      { args: ['-i', '%input%', '-i', 'other.mp4', '%output%'] },
      { args: ['-i', '%input%', '-fs', '100', '%output%'] },
      { args: ['-i', '%input%', '-progress', 'pipe:1', '%output%'] },
      { args: ['-i', '%input%', '-y', '%output%'] },
      { args: ['-i', '%input%', '%output%', '%output%'] },
      { args: ['-i', '%input%-x', '%output%'] },
      { args: ['-i', '%input%', '%output%', '-an'] },
      { args: ['-i', '%input%', 123 as never, '%output%'] },
      { args: ['-i', '%input%', '%output%'], outputExt: '../bad' },
    ]) {
      await expect(
        runner.run({ plan: badPlan as never, input, inputExt: 'mp4' }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    }

    await expect(
      runner.run({
        plan: { args: ['-i', '%input%', '%output%'], outputExt: 'webm' },
        input,
        inputExt: 'mp4',
        outputExt: 'mp4',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    await expect(
      runner.run({
        plan: muteVideo(),
        input,
        inputExt: 'mp4',
        outputExt: '../bad',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    await expect(
      runner.run({
        plan: muteVideo(),
        input,
        inputExt: 'mp4',
        onProgress: 'not-a-fn' as never,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    await expect(
      runner.run({
        plan: muteVideo(),
        input,
        inputExt: 'mp4',
        limits: { maxInputBytes: 0 },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    await expect(
      runner.run({
        plan: muteVideo(),
        input,
        inputExt: 'mp4',
        limits: { maxOutputBytes: 1.5 },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    await expect(
      runner.run({
        plan: muteVideo(),
        input,
        inputExt: 'mp4',
        timeoutMs: 0,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    await expect(
      runner.run({
        plan: muteVideo(),
        input,
        inputExt: 'mp4',
        timeoutMs: 100,
        signal: { aborted: false, addEventListener() {} } as never,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('passes a single -i (no duplicate input) and injects -fs <maxOutputBytes> before output', async () => {
    const argvFile = join(workDir, 'captured-argv.json');
    const script = await writeFakeEngine(
      workDir,
      'capture-argv.mjs',
      `
      import { writeFileSync } from 'node:fs';
      const args = process.argv.slice(2);
      writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify(args));
      const outPath = args[args.length - 1];
      writeFileSync(outPath, Buffer.from([1, 2, 3, 4]));
      `,
    );

    const runner = createNodeFfmpegRunner({
      ffmpegPath: script,
      defaults: { maxOutputBytes: 123456 },
    });
    const out = await runner.run({
      plan: trimVideo({ startSec: 2, endSec: 5 }),
      input,
      inputExt: 'mp4',
    });
    expect(out).toEqual(new Uint8Array([1, 2, 3, 4]));

    const captured = JSON.parse(await readFile(argvFile, 'utf8')) as string[];
    expect(captured.filter((a) => a === '-i')).toHaveLength(1);
    const inputIdx = captured.indexOf('-i');
    expect(captured[inputIdx + 1]).toMatch(/input-[0-9a-f]{16}\.mp4$/);
    // Input seek args (-ss 2 -to 5) appear before -i
    expect(captured.slice(inputIdx - 4, inputIdx)).toEqual(['-ss', '2', '-to', '5']);
    // -fs <maxOutputBytes + 1> appears right before output path
    expect(captured.slice(-3, -1)).toEqual(['-fs', '123457']);
    expect(captured[captured.length - 1]).toMatch(/output-[0-9a-f]{16}\.mp4$/);
    expect(captured).not.toContain('%input%');
    expect(captured).not.toContain('%output%');

    // MAX_SAFE_INTEGER omits -fs rather than overflowing safe integers.
    await runner.run({
      plan: muteVideo(),
      input,
      inputExt: 'mp4',
      limits: { maxOutputBytes: Number.MAX_SAFE_INTEGER },
    });
    const maxCaptured = JSON.parse(await readFile(argvFile, 'utf8')) as string[];
    expect(maxCaptured).not.toContain('-fs');
  });

  it('parses >64KB stdout chunks, split progress lines, out_time_us/ms/HMS, and ignores callback throws', async () => {
    const script = await writeFakeEngine(
      workDir,
      'progress-chunks.mjs',
      `
      import { writeFileSync } from 'node:fs';
      const outPath = process.argv[process.argv.length - 1];
      // Chunk > 64KB containing valid progress lines
      const bigPad = 'frame=1\\n'.repeat(12000); // > 96 KB
      process.stdout.write(bigPad + 'out_time_us=1500000\\nprogress=continue\\n');
      // Split a line across two writes
      process.stdout.write('out_time_ms=275');
      setTimeout(() => {
        process.stdout.write('0000\\nprogress=continue\\n');
        process.stdout.write('out_time=N/A\\nout_time=00:01:02.500000\\nprogress=end\\n');
        writeFileSync(outPath, Buffer.from([9, 8, 7]));
        process.exit(0);
      }, 20);
      `,
    );

    const events: Array<{ phase: string; completed?: number }> = [];
    const runner = createNodeFfmpegRunner({ ffmpegPath: script });
    const out = await runner.run({
      plan: muteVideo(),
      input,
      inputExt: 'mp4',
      onProgress: (e) => {
        events.push(e as { phase: string; completed?: number });
        throw new Error('advisory progress throw');
      },
    });
    expect(out).toEqual(new Uint8Array([9, 8, 7]));
    expect(events).toEqual([
      { phase: 'process', completed: 1.5 },
      { phase: 'process', completed: 2.75 },
      { phase: 'process', completed: 62.5 },
    ]);
  });

  it('maps exit 0 with missing output or empty output to PROCESSING_FAILED (never raw ENOENT)', async () => {
    const missingScript = await writeFakeEngine(workDir, 'no-output.mjs', 'process.exit(0);');
    await expect(
      createNodeFfmpegRunner({ ffmpegPath: missingScript }).run({
        plan: muteVideo(),
        input,
        inputExt: 'mp4',
      }),
    ).rejects.toMatchObject({ code: 'PROCESSING_FAILED' });

    const emptyScript = await writeFakeEngine(
      workDir,
      'empty-output.mjs',
      `
      import { writeFileSync } from 'node:fs';
      writeFileSync(process.argv[process.argv.length - 1], Buffer.alloc(0));
      `,
    );
    await expect(
      createNodeFfmpegRunner({ ffmpegPath: emptyScript }).run({
        plan: muteVideo(),
        input,
        inputExt: 'mp4',
      }),
    ).rejects.toMatchObject({ code: 'PROCESSING_FAILED' });
  });

  it('maps signal-killed child (code null) to PROCESSING_FAILED', async () => {
    const sigScript = await writeFakeEngine(
      workDir,
      'signal-kill.mjs',
      `process.kill(process.pid, 'SIGKILL');`,
    );
    await expect(
      createNodeFfmpegRunner({ ffmpegPath: sigScript }).run({
        plan: muteVideo(),
        input,
        inputExt: 'mp4',
      }),
    ).rejects.toMatchObject({ code: 'PROCESSING_FAILED' });
  });

  it('cleans up temp directories on both success and failure', async () => {
    const before = new Set((await readdir(tmpdir())).filter((n) => n.startsWith('leviro-media-')));

    const okScript = await writeFakeEngine(
      workDir,
      'ok.mjs',
      `
      import { writeFileSync } from 'node:fs';
      writeFileSync(process.argv[process.argv.length - 1], Buffer.from([1, 2]));
      `,
    );
    await createNodeFfmpegRunner({ ffmpegPath: okScript }).run({
      plan: muteVideo(),
      input,
      inputExt: 'mp4',
    });

    const failScript = await writeFakeEngine(workDir, 'fail.mjs', 'process.exit(1);');
    await expect(
      createNodeFfmpegRunner({ ffmpegPath: failScript }).run({
        plan: muteVideo(),
        input,
        inputExt: 'mp4',
      }),
    ).rejects.toMatchObject({ code: 'PROCESSING_FAILED' });

    const after = (await readdir(tmpdir())).filter((n) => n.startsWith('leviro-media-'));
    const leaked = after.filter((n) => !before.has(n));
    expect(leaked).toEqual([]);
  });

  it('rejects non-regular output files (directory and symlink) with PROCESSING_FAILED', async () => {
    const dirOutputScript = await writeFakeEngine(
      workDir,
      'dir-output.mjs',
      `
      import { mkdirSync } from 'node:fs';
      mkdirSync(process.argv[process.argv.length - 1]);
      `,
    );
    await expect(
      createNodeFfmpegRunner({ ffmpegPath: dirOutputScript }).run({
        plan: muteVideo(),
        input,
        inputExt: 'mp4',
      }),
    ).rejects.toMatchObject({ code: 'PROCESSING_FAILED' });

    const symlinkScript = await writeFakeEngine(
      workDir,
      'symlink-output.mjs',
      `
      import { symlinkSync, writeFileSync } from 'node:fs';
      import { dirname, join } from 'node:path';
      const outPath = process.argv[process.argv.length - 1];
      const target = join(dirname(outPath), 'real.bin');
      writeFileSync(target, Buffer.from([1, 2, 3, 4]));
      symlinkSync(target, outPath);
      `,
    );
    await expect(
      createNodeFfmpegRunner({ ffmpegPath: symlinkScript }).run({
        plan: muteVideo(),
        input,
        inputExt: 'mp4',
      }),
    ).rejects.toMatchObject({ code: 'PROCESSING_FAILED' });
  });

  it('bounds reading when a file grows past maxOutputBytes after stat and closes handle', async () => {
    const okScript = await writeFakeEngine(workDir, 'ok-grow.mjs', `process.exit(0);`);

    const readRequests: number[] = [];
    let closed = false;
    let readCall = 0;

    vi.resetModules();
    vi.doMock('node:fs/promises', async () => {
      const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
      return {
        ...actual,
        open: async () => ({
          stat: async () => ({ isFile: () => true, size: 16 }),
          read: async (buf: Uint8Array, offset: number, length: number) => {
            readRequests.push(length);
            readCall++;
            if (readCall === 1) {
              buf.fill(1, offset, offset + 16);
              return { bytesRead: 16, buffer: buf };
            }
            // Simulate file that grew well past maxOutputBytes (32) between stat and read
            buf.fill(2, offset, offset + length);
            return { bytesRead: length, buffer: buf };
          },
          close: async () => {
            closed = true;
          },
        }),
      };
    });

    try {
      const { createNodeFfmpegRunner: mockedCreate } = await import('../src/node-ffmpeg.js');
      await expect(
        mockedCreate({ ffmpegPath: okScript }).run({
          plan: muteVideo(),
          input,
          inputExt: 'mp4',
          limits: { maxOutputBytes: 32 },
        }),
      ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });

      expect(closed).toBe(true);
      // Must never request more than remaining + 1 (17 bytes on probe, 33 bytes total)
      expect(readRequests).toEqual([16, 17]);
    } finally {
      vi.doUnmock('node:fs/promises');
      vi.resetModules();
    }
  });

  it('retains a rolling stderr tail when stderr exceeds 64 KB', async () => {
    const bigStderrScript = await writeFakeEngine(
      workDir,
      'big-stderr.mjs',
      `
      process.stderr.write('EARLY_MARKER_' + 'x'.repeat(70000) + 'TAIL_ERROR_MARKER');
      process.exit(1);
      `,
    );
    let err: unknown;
    try {
      await createNodeFfmpegRunner({ ffmpegPath: bigStderrScript }).run({
        plan: muteVideo(),
        input,
        inputExt: 'mp4',
      });
    } catch (e) {
      err = e;
    }
    expect(err).toMatchObject({ code: 'PROCESSING_FAILED' });
    expect((err as Error).message).toContain('TAIL_ERROR_MARKER');
    expect((err as Error).message).not.toContain('EARLY_MARKER');
  });
});
