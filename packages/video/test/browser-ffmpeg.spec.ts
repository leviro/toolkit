import { describe, expect, it, vi } from 'vitest';
import {
  createBrowserFfmpegRunner,
  type FfmpegInstanceLike,
  readDeviceHints,
} from '../src/browser-ffmpeg.js';
import { muteVideo } from '../src/index.js';

/**
 * Contract tests against a structural fake of `@ffmpeg/ffmpeg`. These verify
 * THE WRAPPER (token substitution, caps, cleanup, cancellation) — not the WASM
 * engine, which only a real browser can exercise (README "Limitations").
 */
const SENTINEL = new Uint8Array([9, 9, 9, 9, 9]);
const OUTPUT_NAME = /^output-[0-9a-f]+\.[A-Za-z0-9]{1,5}$/;

function makeFake(overrides: Partial<FfmpegInstanceLike> = {}) {
  const files = new Map<string, Uint8Array>();
  const execCalls: string[][] = [];
  let terminated = false;
  let loadCount = 0;
  const fake = {
    files,
    execCalls,
    loadCount: () => loadCount,
    isTerminated: () => terminated,
    async load() {
      loadCount++;
    },
    async writeFile(name: string, data: Uint8Array) {
      if (terminated) throw new Error('engine terminated');
      files.set(name, data);
    },
    async exec(args: string[]) {
      execCalls.push([...args]);
      if (terminated) throw new Error('engine terminated');
      // Simulate the engine: it writes its output file during exec.
      for (const arg of args) {
        if (OUTPUT_NAME.test(arg)) files.set(arg, SENTINEL);
      }
      return 0;
    },
    async readFile(name: string) {
      const data = files.get(name);
      if (data === undefined) throw new Error(`file not found: ${name}`);
      return data;
    },
    deleteFile(name: string) {
      files.delete(name);
    },
    terminate() {
      terminated = true;
    },
    ...overrides,
  };
  return fake as FfmpegInstanceLike &
    typeof fake & { loadCount: () => number; isTerminated: () => boolean };
}

const input = new Uint8Array([1, 2, 3, 4, 5]);

describe('createBrowserFfmpegRunner', () => {
  it('substitutes tokens with runner-generated names — no caller string reaches exec', async () => {
    const fake = makeFake();
    const runner = createBrowserFfmpegRunner({ ffmpeg: fake });
    const out = await runner.run({ plan: muteVideo(), input, inputExt: 'mp4' });
    expect(out).toEqual(SENTINEL); // what the fake "engine" produced
    expect(fake.execCalls).toHaveLength(1);
    const args = fake.execCalls[0] ?? [];
    expect(args).not.toContain('%input%');
    expect(args).not.toContain('%output%');
    // Generated names: prefix-hex.ext, no path separators, no user input.
    for (const arg of args) {
      if (arg.includes('.')) expect(arg).toMatch(/^(input|output)-[0-9a-f]{16}\.(mp4|webm)$/);
    }
  });

  it('uses the plan outputExt, falling back to inputExt', async () => {
    const fake = makeFake();
    const runner = createBrowserFfmpegRunner({ ffmpeg: fake });
    await runner.run({
      plan: { args: ['-i', '%input%', '%output%'], outputExt: 'webm' },
      input,
      inputExt: 'mp4',
    });
    const args = fake.execCalls[0] ?? [];
    expect(args.some((a) => a.endsWith('.webm'))).toBe(true);

    const fake2 = makeFake();
    await createBrowserFfmpegRunner({ ffmpeg: fake2 }).run({
      plan: muteVideo(),
      input,
      inputExt: 'mov',
    });
    const args2 = fake2.execCalls[0] ?? [];
    expect(args2.some((a) => a.endsWith('.mov'))).toBe(true);
  });

  it('rejects hostile extensions before touching the engine', async () => {
    const fake = makeFake();
    const runner = createBrowserFfmpegRunner({ ffmpeg: fake });
    for (const bad of ['../../etc/passwd', 'mp4 ', 'a.b', 'x'.repeat(6), '-c', '', null]) {
      await expect(
        runner.run({ plan: muteVideo(), input, inputExt: bad as never }),
      ).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
    }
    expect(fake.execCalls).toHaveLength(0);
  });

  it('enforces the input cap BEFORE writeFile', async () => {
    const fake = makeFake();
    const runner = createBrowserFfmpegRunner({ ffmpeg: fake });
    await expect(
      runner.run({ plan: muteVideo(), input, inputExt: 'mp4', limits: { maxInputBytes: 4 } }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
    expect(fake.files.size).toBe(0);
    expect(fake.execCalls).toHaveLength(0);
  });

  it('enforces the output cap after exec', async () => {
    const fake = makeFake();
    const runner = createBrowserFfmpegRunner({ ffmpeg: fake });
    await expect(
      runner.run({ plan: muteVideo(), input, inputExt: 'mp4', limits: { maxOutputBytes: 4 } }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
  });

  it('cleans up the virtual FS on success and on failure', async () => {
    const fake = makeFake();
    await createBrowserFfmpegRunner({ ffmpeg: fake }).run({
      plan: muteVideo(),
      input,
      inputExt: 'mp4',
    });
    expect(fake.files.size).toBe(0);

    const fake2 = makeFake({
      exec: async () => {
        throw new Error('engine died');
      },
    });
    await expect(
      createBrowserFfmpegRunner({ ffmpeg: fake2 }).run({
        plan: muteVideo(),
        input,
        inputExt: 'mp4',
      }),
    ).rejects.toMatchObject({ code: 'PROCESSING_FAILED' });
    expect(fake2.files.size).toBe(0);
  });

  it('loads once with the caller config and reuses the instance', async () => {
    const fake = makeFake();
    const runner = createBrowserFfmpegRunner({ ffmpeg: fake, loadConfig: { coreURL: '/x.js' } });
    const load = vi.spyOn(fake, 'load');
    await runner.run({ plan: muteVideo(), input, inputExt: 'mp4' });
    await runner.run({ plan: muteVideo(), input, inputExt: 'mp4' });
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith({ coreURL: '/x.js' });
  });

  it('abort terminates the engine and surfaces ABORTED, not the exec rejection', async () => {
    // A blocking exec: the run sits INSIDE ffmpeg.exec when the cancel lands,
    // which is the only state in which terminate() is meaningful.
    const calls: string[][] = [];
    let onTerminate: (() => void) | undefined;
    const blocked: FfmpegInstanceLike = {
      async load() {},
      async writeFile() {},
      exec(args) {
        calls.push([...args]);
        return new Promise((_resolve, reject) => {
          onTerminate = () => reject(new Error('engine terminated'));
        });
      },
      async readFile() {
        throw new Error('unreachable');
      },
      terminate() {
        onTerminate?.();
      },
    };
    const runner = createBrowserFfmpegRunner({ ffmpeg: blocked });
    const controller = new AbortController();
    const runPromise = runner.run({
      plan: muteVideo(),
      input,
      inputExt: 'mp4',
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(calls.length).toBe(1));
    controller.abort();
    await expect(runPromise).rejects.toMatchObject({ code: 'ABORTED' });
  });

  it('pre-aborted signal never reaches the engine', async () => {
    const fake = makeFake();
    const controller = new AbortController();
    controller.abort();
    await expect(
      createBrowserFfmpegRunner({ ffmpeg: fake }).run({
        plan: muteVideo(),
        input,
        inputExt: 'mp4',
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ code: 'ABORTED' });
    expect(fake.loadCount()).toBe(0);
  });

  it('rejects a missing ffmpeg instance at construction', () => {
    expect(() => createBrowserFfmpegRunner({} as never)).toThrow(/ffmpeg/);
  });
});

describe('readDeviceHints (node context)', () => {
  it('reports what the host exposes and never guesses', () => {
    const hints = readDeviceHints();
    expect(hints.hasWasm).toBe(true); // WebAssembly always exists in Node 20+
    expect(hints.coarsePointer).toBe(false); // no matchMedia in node
    expect(hints.deviceMemoryGb).toBeUndefined(); // node has no deviceMemory
  });
});
