import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
    // -fs <maxOutputBytes> appears right before output path
    expect(captured.slice(-3, -1)).toEqual(['-fs', '123456']);
    expect(captured[captured.length - 1]).toMatch(/output-[0-9a-f]{16}\.mp4$/);
    expect(captured).not.toContain('%input%');
    expect(captured).not.toContain('%output%');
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
});
