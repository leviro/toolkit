import { describe, expect, it, vi } from 'vitest';
import {
  createBrowserFfmpegRunner,
  type FfmpegInstanceLike,
  type FfmpegProgressEvent,
  readDeviceHints,
} from '../src/browser-ffmpeg.js';
import { muteVideo } from '../src/index.js';

/**
 * Contract tests against a structural fake of `@ffmpeg/ffmpeg` 0.12. These
 * verify the wrapper (token substitution, `-fs` injection, exit/output
 * checks, serialized concurrency, load recovery, termination/reload, async
 * cleanup, cancellation/timeout precedence, and progress listener cleanup) —
 * not the real WASM engine, which runs only in a browser (README "Limitations").
 */
const SENTINEL = new Uint8Array([9, 9, 9, 9, 9]);
const OUTPUT_NAME = /^output2?-[0-9a-f]+\.[A-Za-z0-9]{1,5}$/;

function makeFake(overrides: Partial<FfmpegInstanceLike> = {}) {
  const files = new Map<string, Uint8Array>();
  const execCalls: string[][] = [];
  let terminated = false;
  let loadCount = 0;
  const listeners = new Map<'progress', Set<(e: FfmpegProgressEvent) => void>>();

  const fake = {
    files,
    execCalls,
    listeners,
    loadCount: () => loadCount,
    isTerminated: () => terminated,
    emitProgress(e: FfmpegProgressEvent) {
      for (const cb of listeners.get('progress') ?? []) cb(e);
    },
    async load() {
      loadCount++;
      terminated = false;
      return true;
    },
    async writeFile(name: string, data: Uint8Array) {
      if (terminated) throw new Error('engine terminated');
      files.set(name, data);
      return true;
    },
    async exec(args: string[]) {
      execCalls.push([...args]);
      if (terminated) throw new Error('engine terminated');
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
    async deleteFile(name: string) {
      files.delete(name);
      return true;
    },
    terminate() {
      terminated = true;
    },
    on(event: 'progress', cb: (e: FfmpegProgressEvent) => void) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(cb);
    },
    off(event: 'progress', cb: (e: FfmpegProgressEvent) => void) {
      listeners.get(event)?.delete(cb);
    },
    ...overrides,
  };
  return fake as FfmpegInstanceLike &
    typeof fake & {
      loadCount: () => number;
      isTerminated: () => boolean;
      emitProgress: (e: FfmpegProgressEvent) => void;
    };
}

const input = new Uint8Array([1, 2, 3, 4, 5]);

describe('createBrowserFfmpegRunner', () => {
  it('substitutes tokens with runner-generated names and injects -fs before output', async () => {
    const fake = makeFake();
    const runner = createBrowserFfmpegRunner({
      ffmpeg: fake,
      defaults: { maxOutputBytes: 4096 },
    });
    const out = await runner.run({ plan: muteVideo(), input, inputExt: 'mp4' });
    expect(out).toEqual(SENTINEL);
    expect(fake.execCalls).toHaveLength(1);
    const args = fake.execCalls[0] ?? [];
    expect(args).not.toContain('%input%');
    expect(args).not.toContain('%output%');
    // Only a single -i (no duplicate inputs)
    expect(args.filter((a) => a === '-i')).toHaveLength(1);
    // -fs <maxOutputBytes + 1> injected right before output name
    expect(args.slice(-3, -1)).toEqual(['-fs', '4097']);
    expect(args[args.length - 1]).toMatch(/^output-[0-9a-f]{16}\.mp4$/);
    for (const arg of args) {
      if (arg.includes('.')) expect(arg).toMatch(/^(input|output)-[0-9a-f]{16}\.(mp4|webm)$/);
    }

    // At MAX_SAFE_INTEGER, -fs is omitted rather than overflowing safe integers.
    await runner.run({
      plan: muteVideo(),
      input,
      inputExt: 'mp4',
      limits: { maxOutputBytes: Number.MAX_SAFE_INTEGER },
    });
    const maxArgs = fake.execCalls[1] ?? [];
    expect(maxArgs).not.toContain('-fs');
  });

  it('uses the plan outputExt, falling back to inputExt, and rejects conflicting outputExt', async () => {
    const fake = makeFake();
    const runner = createBrowserFfmpegRunner({ ffmpeg: fake });
    await runner.run({
      plan: { args: ['-i', '%input%', '%output%'], outputExt: 'webm' },
      input,
      inputExt: 'mp4',
    });
    const args = fake.execCalls[0] ?? [];
    expect(args[args.length - 1]?.endsWith('.webm')).toBe(true);

    // Matching explicit outputExt is accepted; conflicting outputExt is rejected.
    await runner.run({
      plan: { args: ['-i', '%input%', '%output%'], outputExt: 'webm' },
      input,
      inputExt: 'mp4',
      outputExt: 'WEBM',
    });
    await expect(
      runner.run({
        plan: { args: ['-i', '%input%', '%output%'], outputExt: 'webm' },
        input,
        inputExt: 'mp4',
        outputExt: 'mp4',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    const fake2 = makeFake();
    await createBrowserFfmpegRunner({ ffmpeg: fake2 }).run({
      plan: muteVideo(),
      input,
      inputExt: 'mov',
    });
    const args2 = fake2.execCalls[0] ?? [];
    expect(args2[args2.length - 1]?.endsWith('.mov')).toBe(true);
  });

  it('rejects hostile extensions, malformed plans, and invalid options before touching the engine', async () => {
    const fake = makeFake();
    const runner = createBrowserFfmpegRunner({ ffmpeg: fake });
    for (const bad of ['../../etc/passwd', 'mp4 ', 'a.b', 'x'.repeat(6), '-c', '', null]) {
      await expect(
        runner.run({ plan: muteVideo(), input, inputExt: bad as never }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    }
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
      { args: ['-i', '%input%', '%output%'], outputExt: '../../bad' },
    ]) {
      await expect(
        runner.run({ plan: badPlan as never, input, inputExt: 'mp4' }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    }
    for (const badLimit of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '10']) {
      await expect(
        runner.run({
          plan: muteVideo(),
          input,
          inputExt: 'mp4',
          limits: { maxInputBytes: badLimit as never },
        }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
      await expect(
        runner.run({
          plan: muteVideo(),
          input,
          inputExt: 'mp4',
          limits: { maxOutputBytes: badLimit as never },
        }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
      await expect(
        runner.run({
          plan: muteVideo(),
          input,
          inputExt: 'mp4',
          timeoutMs: badLimit as never,
        }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    }
    await expect(
      runner.run({ plan: muteVideo(), input, inputExt: 'mp4', onProgress: 'nope' as never }),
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
    await expect(runner.run(null as never)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(fake.loadCount()).toBe(0);
    expect(fake.execCalls).toHaveLength(0);
  });

  it('rejects nonzero, undefined, or non-number exec return codes without reading output', async () => {
    for (const code of [1, 255, undefined, null, '0', Number.NaN, 1.5]) {
      const readFile = vi.fn(async () => SENTINEL);
      const fake = makeFake({
        exec: async () => code as never,
        readFile,
      });
      await expect(
        createBrowserFfmpegRunner({ ffmpeg: fake }).run({
          plan: muteVideo(),
          input,
          inputExt: 'mp4',
        }),
      ).rejects.toMatchObject({ code: 'PROCESSING_FAILED' });
      expect(readFile).not.toHaveBeenCalled();
    }
  });

  it('rejects missing, empty, or invalid readFile output with PROCESSING_FAILED', async () => {
    const missingFake = makeFake({
      exec: async () => 0, // returns 0 without writing output
    });
    await expect(
      createBrowserFfmpegRunner({ ffmpeg: missingFake }).run({
        plan: muteVideo(),
        input,
        inputExt: 'mp4',
      }),
    ).rejects.toMatchObject({ code: 'PROCESSING_FAILED' });

    for (const badOut of [new Uint8Array(0), '', new ArrayBuffer(0), null, undefined, 42, {}]) {
      const fake = makeFake({
        readFile: async () => badOut as never,
      });
      await expect(
        createBrowserFfmpegRunner({ ffmpeg: fake }).run({
          plan: muteVideo(),
          input,
          inputExt: 'mp4',
        }),
      ).rejects.toMatchObject({ code: 'PROCESSING_FAILED' });
    }
  });

  it('accepts string, ArrayBuffer, and ArrayBufferView outputs and enforces maxOutputBytes after encoding', async () => {
    const textFake = makeFake({
      readFile: async () => 'hello world',
    });
    const textOut = await createBrowserFfmpegRunner({ ffmpeg: textFake }).run({
      plan: muteVideo(),
      input,
      inputExt: 'mp4',
      limits: { maxOutputBytes: 11 },
    });
    expect(textOut).toEqual(new TextEncoder().encode('hello world'));

    // Multi-byte UTF-8 string exceeding maxOutputBytes after encoding
    const utf8Fake = makeFake({
      readFile: async () => 'ééé', // 6 UTF-8 bytes
    });
    await expect(
      createBrowserFfmpegRunner({ ffmpeg: utf8Fake }).run({
        plan: muteVideo(),
        input,
        inputExt: 'mp4',
        limits: { maxOutputBytes: 5 },
      }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });

    // ASCII/long string already > maxOutputBytes rejected before TextEncoder allocation
    const longStringFake = makeFake({
      readFile: async () => 'x'.repeat(20),
    });
    const encodeSpy = vi.spyOn(TextEncoder.prototype, 'encode');
    await expect(
      createBrowserFfmpegRunner({ ffmpeg: longStringFake }).run({
        plan: muteVideo(),
        input,
        inputExt: 'mp4',
        limits: { maxOutputBytes: 10 },
      }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
    expect(encodeSpy).not.toHaveBeenCalled();
    encodeSpy.mockRestore();

    const abFake = makeFake({
      readFile: async () => new Uint8Array([10, 20, 30]).buffer,
    });
    const abOut = await createBrowserFfmpegRunner({ ffmpeg: abFake }).run({
      plan: muteVideo(),
      input,
      inputExt: 'mp4',
    });
    expect(abOut).toEqual(new Uint8Array([10, 20, 30]));
  });

  it('deletes stale output before exec so exit 0 without writing never returns stale bytes', async () => {
    const deleteCalls: string[] = [];
    let outputName: string | undefined;
    const base = makeFake();
    const fake = makeFake({
      async writeFile(name, data) {
        await base.writeFile(name, data);
        // Simulate an unexpected stale output file existing before exec under the exact outputName.
        if (outputName) base.files.set(outputName, new Uint8Array([7, 7, 7]));
      },
      async exec() {
        return 0; // returns 0 without writing output
      },
      async readFile(name) {
        return await base.readFile(name);
      },
      async deleteFile(name) {
        if (name.startsWith('output-')) outputName = name;
        deleteCalls.push(name);
        return await base.deleteFile(name);
      },
    });
    await expect(
      createBrowserFfmpegRunner({ ffmpeg: fake }).run({
        plan: muteVideo(),
        input,
        inputExt: 'mp4',
      }),
    ).rejects.toMatchObject({ code: 'PROCESSING_FAILED' });
    expect(deleteCalls.filter((n) => n === outputName).length).toBeGreaterThanOrEqual(2);
    expect(base.files.size).toBe(0);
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

  it('awaits async deleteFile cleanup on success, failure, and abort, catching sync/async cleanup errors', async () => {
    let cleanupDone = false;
    const fake = makeFake({
      async deleteFile(name) {
        await new Promise((r) => setTimeout(r, 20));
        fake.files.delete(name);
        cleanupDone = true;
        return true;
      },
    });
    await createBrowserFfmpegRunner({ ffmpeg: fake }).run({
      plan: muteVideo(),
      input,
      inputExt: 'mp4',
    });
    expect(cleanupDone).toBe(true);
    expect(fake.files.size).toBe(0);

    // Sync throw + async rejection in deleteFile must not mask exec error or throw unhandled
    const throwingCleanup = makeFake({
      exec: async () => {
        throw new Error('engine died');
      },
      deleteFile(name) {
        if (name.startsWith('input-')) throw new Error('sync delete error');
        return Promise.reject(new Error('async delete error'));
      },
    });
    await expect(
      createBrowserFfmpegRunner({ ffmpeg: throwingCleanup }).run({
        plan: muteVideo(),
        input,
        inputExt: 'mp4',
      }),
    ).rejects.toMatchObject({ code: 'PROCESSING_FAILED' });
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

  it('recovers when load() fails so a subsequent run retries initialization', async () => {
    let attempts = 0;
    const base = makeFake();
    const fake = makeFake({
      async load(_cfg) {
        attempts++;
        if (attempts === 1) throw new Error('network error');
        return await base.load();
      },
      writeFile: base.writeFile,
      exec: base.exec,
      readFile: base.readFile,
      deleteFile: base.deleteFile,
    });
    const runner = createBrowserFfmpegRunner({ ffmpeg: fake });
    await expect(runner.run({ plan: muteVideo(), input, inputExt: 'mp4' })).rejects.toMatchObject({
      code: 'PROCESSING_FAILED',
    });
    const out = await runner.run({ plan: muteVideo(), input, inputExt: 'mp4' });
    expect(out).toEqual(SENTINEL);
    expect(attempts).toBe(2);
  });

  it('reloads after terminate() on abort or timeout instead of writing to a dead worker', async () => {
    let terminated = false;
    let loadCalls = 0;
    let releaseExec: (() => void) | undefined;
    const files = new Map<string, Uint8Array>();

    const engine: FfmpegInstanceLike = {
      async load() {
        loadCalls++;
        terminated = false;
        return true;
      },
      async writeFile(name, data) {
        if (terminated) throw new Error('dead worker');
        files.set(name, data);
        return true;
      },
      exec(args) {
        if (terminated) return Promise.reject(new Error('dead worker'));
        if (loadCalls === 1) {
          return new Promise<number>((_resolve, reject) => {
            releaseExec = () => reject(new Error('terminated'));
          });
        }
        for (const a of args) {
          if (OUTPUT_NAME.test(a)) files.set(a, SENTINEL);
        }
        return Promise.resolve(0);
      },
      async readFile(name) {
        const d = files.get(name);
        if (!d) throw new Error('missing');
        return d;
      },
      async deleteFile(name) {
        files.delete(name);
        return true;
      },
      terminate() {
        terminated = true;
        releaseExec?.();
      },
    };

    const runner = createBrowserFfmpegRunner({ ffmpeg: engine });
    const controller = new AbortController();
    const p1 = runner.run({
      plan: muteVideo(),
      input,
      inputExt: 'mp4',
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(releaseExec).toBeDefined());
    controller.abort();
    await expect(p1).rejects.toMatchObject({ code: 'ABORTED' });

    // Next run must call load() again and succeed cleanly.
    const out2 = await runner.run({ plan: muteVideo(), input, inputExt: 'mp4' });
    expect(out2).toEqual(SENTINEL);
    expect(loadCalls).toBe(2);
  });

  it('respects ffmpeg.loaded on pre-loaded and externally terminated instances', async () => {
    const files = new Map<string, Uint8Array>();
    let loadCalls = 0;
    let isLoaded = true;
    const engine: FfmpegInstanceLike = {
      get loaded() {
        return isLoaded;
      },
      async load() {
        loadCalls++;
        isLoaded = true;
        return true;
      },
      async writeFile(name, data) {
        if (!isLoaded) throw new Error('not loaded');
        files.set(name, data);
      },
      async exec(args) {
        if (!isLoaded) throw new Error('not loaded');
        for (const a of args) if (OUTPUT_NAME.test(a)) files.set(a, SENTINEL);
        return 0;
      },
      async readFile(name) {
        return files.get(name) ?? new Uint8Array(0);
      },
      async deleteFile(name) {
        files.delete(name);
      },
      terminate() {
        isLoaded = false;
      },
    };

    const runner = createBrowserFfmpegRunner({ ffmpeg: engine });
    // Pre-loaded instance skips redundant load().
    expect(await runner.run({ plan: muteVideo(), input, inputExt: 'mp4' })).toEqual(SENTINEL);
    expect(loadCalls).toBe(0);

    // Externally terminated behind the runner's back: next run detects loaded === false and reloads.
    engine.terminate?.();
    expect(await runner.run({ plan: muteVideo(), input, inputExt: 'mp4' })).toEqual(SENTINEL);
    expect(loadCalls).toBe(1);
  });

  it('does not deadlock queue when deleteFile hangs after terminate or during pre-exec', async () => {
    let stage: 'exec' | 'pre-exec' = 'exec';
    let entered = false;
    let terminated = false;
    let loadCalls = 0;
    const files = new Map<string, Uint8Array>();

    const engine: FfmpegInstanceLike = {
      async load() {
        loadCalls++;
        terminated = false;
        return true;
      },
      async writeFile(name, data) {
        files.set(name, data);
      },
      exec(args) {
        if (stage === 'exec' && loadCalls === 1) {
          entered = true;
          return new Promise<never>(() => {});
        }
        for (const a of args) if (OUTPUT_NAME.test(a)) files.set(a, SENTINEL);
        return Promise.resolve(0);
      },
      async readFile(name) {
        return files.get(name) ?? new Uint8Array(0);
      },
      deleteFile(name) {
        if (terminated) return new Promise<never>(() => {});
        if (stage === 'pre-exec' && files.size > 0 && name.startsWith('output-')) {
          entered = true;
          return new Promise<never>(() => {});
        }
        files.delete(name);
      },
      terminate() {
        terminated = true;
      },
    };

    const runner = createBrowserFfmpegRunner({ ffmpeg: engine });

    // Case 1: hang in exec -> abort calls terminate -> deleteFile in finally would hang if called -> skipped & released.
    const c1 = new AbortController();
    const p1 = runner.run({ plan: muteVideo(), input, inputExt: 'mp4', signal: c1.signal });
    await vi.waitFor(() => expect(entered).toBe(true));
    c1.abort();
    await expect(p1).rejects.toMatchObject({ code: 'ABORTED' });

    // Queued/next run acquires turn promptly and succeeds.
    expect(await runner.run({ plan: muteVideo(), input, inputExt: 'mp4' })).toEqual(SENTINEL);

    // Case 2: pre-exec deleteFile hangs -> abort settles ABORTED and releases turn for next run.
    stage = 'pre-exec';
    entered = false;
    const c2 = new AbortController();
    const p2 = runner.run({ plan: muteVideo(), input, inputExt: 'mp4', signal: c2.signal });
    await vi.waitFor(() => expect(entered).toBe(true));
    c2.abort();
    await expect(p2).rejects.toMatchObject({ code: 'ABORTED' });

    stage = 'exec';
    expect(await runner.run({ plan: muteVideo(), input, inputExt: 'mp4' })).toEqual(SENTINEL);
  });

  it('invalidates stale load generations so late-resolving old load cannot skip reload', async () => {
    let resolveStaleLoad: ((v: boolean) => void) | undefined;
    let loadCalls = 0;
    const files = new Map<string, Uint8Array>();

    const engine: FfmpegInstanceLike = {
      load() {
        loadCalls++;
        if (loadCalls === 1) {
          return new Promise<boolean>((resolve) => {
            resolveStaleLoad = resolve;
          });
        }
        return Promise.resolve(true);
      },
      async writeFile(name, data) {
        files.set(name, data);
      },
      async exec(args) {
        for (const a of args) {
          if (OUTPUT_NAME.test(a)) files.set(a, SENTINEL);
        }
        return 0;
      },
      async readFile(name) {
        return files.get(name) ?? new Uint8Array(0);
      },
      terminate() {},
    };

    const runner = createBrowserFfmpegRunner({ ffmpeg: engine });
    const c1 = new AbortController();
    const p1 = runner.run({ plan: muteVideo(), input, inputExt: 'mp4', signal: c1.signal });
    await vi.waitFor(() => expect(loadCalls).toBe(1));
    c1.abort();
    await expect(p1).rejects.toMatchObject({ code: 'ABORTED' });

    // Old load resolves late after abort incremented generation: must NOT mark engine loaded.
    resolveStaleLoad?.(true);
    await Promise.resolve();

    const out = await runner.run({ plan: muteVideo(), input, inputExt: 'mp4' });
    expect(out).toEqual(SENTINEL);
    expect(loadCalls).toBe(2);
  });

  it('cancellation does not hang even when load/write/exec/read promises ignore terminate', async () => {
    for (const hangStage of ['load', 'writeFile', 'exec', 'readFile'] as const) {
      let stageEntered = false;
      const never = () => new Promise<never>(() => {});
      const engine: FfmpegInstanceLike = {
        load: () => {
          if (hangStage === 'load') {
            stageEntered = true;
            return never();
          }
          return Promise.resolve(true);
        },
        writeFile: () => {
          if (hangStage === 'writeFile') {
            stageEntered = true;
            return never();
          }
          return Promise.resolve(true);
        },
        exec: () => {
          if (hangStage === 'exec') {
            stageEntered = true;
            return never();
          }
          return Promise.resolve(0);
        },
        readFile: () => {
          if (hangStage === 'readFile') {
            stageEntered = true;
            return never();
          }
          return Promise.resolve(SENTINEL);
        },
        terminate() {
          // Intentionally does NOT reject the hanging promise.
        },
      };

      const runner = createBrowserFfmpegRunner({ ffmpeg: engine });
      const controller = new AbortController();
      const runPromise = runner.run({
        plan: muteVideo(),
        input,
        inputExt: 'mp4',
        signal: controller.signal,
      });
      await vi.waitFor(() => expect(stageEntered).toBe(true));
      controller.abort();
      await expect(runPromise).rejects.toMatchObject({ code: 'ABORTED' });
    }
  });

  it('maps timeout to TIMEOUT with precedence over engine rejection', async () => {
    let onTerminate: (() => void) | undefined;
    const engine: FfmpegInstanceLike = {
      async load() {},
      async writeFile() {},
      exec() {
        return new Promise((_resolve, reject) => {
          onTerminate = () => reject(new Error('worker terminated'));
        });
      },
      async readFile() {
        return SENTINEL;
      },
      terminate() {
        onTerminate?.();
      },
    };
    const runner = createBrowserFfmpegRunner({ ffmpeg: engine });
    await expect(
      runner.run({ plan: muteVideo(), input, inputExt: 'mp4', timeoutMs: 25 }),
    ).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  it('serializes concurrent runs on one runner and isolates queued aborts from active runs', async () => {
    let activeExecs = 0;
    let maxConcurrentExecs = 0;
    let releaseFirst!: () => void;
    let execIndex = 0;
    let terminateCalls = 0;
    const files = new Map<string, Uint8Array>();

    const engine: FfmpegInstanceLike = {
      async load() {
        return true;
      },
      async writeFile(name, data) {
        files.set(name, data);
      },
      async exec(args) {
        execIndex++;
        activeExecs++;
        maxConcurrentExecs = Math.max(maxConcurrentExecs, activeExecs);
        try {
          if (execIndex === 1) {
            await new Promise<void>((r) => {
              releaseFirst = r;
            });
          }
          for (const a of args) {
            if (OUTPUT_NAME.test(a)) {
              files.set(a, new Uint8Array([execIndex]));
            }
          }
          return 0;
        } finally {
          activeExecs--;
        }
      },
      async readFile(name) {
        const d = files.get(name);
        if (!d) throw new Error('missing');
        return d;
      },
      async deleteFile(name) {
        files.delete(name);
      },
      terminate() {
        terminateCalls++;
      },
    };

    const runner = createBrowserFfmpegRunner({ ffmpeg: engine });
    const p1 = runner.run({ plan: muteVideo(), input, inputExt: 'mp4' });
    await vi.waitFor(() => expect(execIndex).toBe(1));

    // Queue Run 2 (will abort while queued) and Run 3 (will run after Run 1).
    const c2 = new AbortController();
    const p2 = runner.run({ plan: muteVideo(), input, inputExt: 'mp4', signal: c2.signal });
    const p3 = runner.run({ plan: muteVideo(), input, inputExt: 'mp4' });

    c2.abort();
    await expect(p2).rejects.toMatchObject({ code: 'ABORTED' });
    expect(terminateCalls).toBe(0); // Must NOT disturb active Run 1!

    releaseFirst();
    const [out1, out3] = await Promise.all([p1, p3]);
    expect(out1).toEqual(new Uint8Array([1]));
    expect(out3).toEqual(new Uint8Array([2]));
    expect(maxConcurrentExecs).toBe(1);
    expect(files.size).toBe(0);
  });

  it('keeps distinct runner instances independent', async () => {
    let releaseA!: () => void;
    let aEntered = false;
    const fakeA = makeFake({
      async exec(args) {
        aEntered = true;
        await new Promise<void>((r) => {
          releaseA = r;
        });
        for (const a of args) if (OUTPUT_NAME.test(a)) fakeA.files.set(a, SENTINEL);
        return 0;
      },
    });
    const fakeB = makeFake();
    const runnerA = createBrowserFfmpegRunner({ ffmpeg: fakeA });
    const runnerB = createBrowserFfmpegRunner({ ffmpeg: fakeB });

    const pA = runnerA.run({ plan: muteVideo(), input, inputExt: 'mp4' });
    await vi.waitFor(() => expect(aEntered).toBe(true));

    // runnerB completes immediately without waiting for runnerA.
    const outB = await runnerB.run({ plan: muteVideo(), input, inputExt: 'mp4' });
    expect(outB).toEqual(SENTINEL);

    releaseA();
    expect(await pA).toEqual(SENTINEL);
  });

  it('wires onProgress via on/off, ignores callback errors, and cleans up listener in finally', async () => {
    const events: Array<{ phase: string; ratio?: number; completed?: number }> = [];
    const base = makeFake();
    const fake = makeFake({
      load: base.load,
      writeFile: base.writeFile,
      readFile: base.readFile,
      deleteFile: base.deleteFile,
      on: base.on,
      off: base.off,
      async exec(args) {
        base.emitProgress({ progress: 0.5, time: 2_500_000 });
        base.emitProgress({ progress: 1.2, time: 5_000_000 });
        return await base.exec(args);
      },
    });
    const runner = createBrowserFfmpegRunner({ ffmpeg: fake });
    await runner.run({
      plan: muteVideo(),
      input,
      inputExt: 'mp4',
      onProgress: (e) => {
        events.push(e);
        throw new Error('advisory error');
      },
    });
    expect(events).toEqual([
      { phase: 'process', ratio: 0.5, completed: 2.5 },
      { phase: 'process', ratio: 1, completed: 5 },
    ]);
    expect(base.listeners.get('progress')?.size ?? 0).toBe(0);

    // Listener also cleaned up when exec fails.
    const failing = makeFake({
      on: base.on,
      off: base.off,
      exec: async () => 1,
    });
    await expect(
      createBrowserFfmpegRunner({ ffmpeg: failing }).run({
        plan: muteVideo(),
        input,
        inputExt: 'mp4',
        onProgress: () => {},
      }),
    ).rejects.toMatchObject({ code: 'PROCESSING_FAILED' });
    expect(base.listeners.get('progress')?.size ?? 0).toBe(0);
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

  it('rejects invalid constructor options and defaults', () => {
    const fake = makeFake();
    expect(() => createBrowserFfmpegRunner({} as never)).toThrow(/ffmpeg/);
    expect(() => createBrowserFfmpegRunner(null as never)).toThrow(/plain object/);
    expect(() =>
      createBrowserFfmpegRunner({ ffmpeg: fake, defaults: { maxInputBytes: 0 } }),
    ).toThrow(/positive safe integer/);
    expect(() =>
      createBrowserFfmpegRunner({ ffmpeg: fake, defaults: { maxOutputBytes: -5 } }),
    ).toThrow(/positive safe integer/);
    expect(() => createBrowserFfmpegRunner({ ffmpeg: fake, defaults: { timeoutMs: 1.5 } })).toThrow(
      /positive safe integer/,
    );
  });
});

describe('readDeviceHints (node context)', () => {
  it('reports what the host exposes and never guesses', () => {
    const hints = readDeviceHints();
    expect(hints.hasWasm).toBe(true);
    expect(hints.coarsePointer).toBe(false);
    expect(hints.deviceMemoryGb).toBeUndefined();
  });
});
