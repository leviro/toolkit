import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildJpeg } from './image-builders.js';

const ROOT = resolve(import.meta.dirname, '../../..');
const ESBUILD_BIN = join(ROOT, 'node_modules', 'esbuild', 'bin', 'esbuild');
const RESOLVE_DIR = join(ROOT, 'packages', 'toolkit');

interface EsbuildMeta {
  inputs: Record<string, { imports?: Array<{ path: string; external?: boolean }> }>;
  outputs: Record<string, { imports?: Array<{ path: string; external?: boolean }> }>;
}

function bundleForBrowser(source: string): {
  code: string;
  meta: EsbuildMeta;
  outFile: string;
  cleanup: () => void;
} {
  expect(existsSync(ESBUILD_BIN), `esbuild binary missing at ${ESBUILD_BIN}`).toBe(true);
  const dir = mkdtempSync(join(tmpdir(), 'toolkit-pdf-browser-bundle-'));
  const outFile = join(dir, 'bundle.mjs');
  const metaFile = join(dir, 'meta.json');
  try {
    // No --external:sharp — browser bundles must succeed cleanly without ever
    // resolving sharp or Node-only adapters.
    execFileSync(
      process.execPath,
      [
        ESBUILD_BIN,
        '--bundle',
        '--format=esm',
        '--platform=browser',
        '--loader=js',
        `--metafile=${metaFile}`,
        `--outfile=${outFile}`,
      ],
      { cwd: RESOLVE_DIR, input: source, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    const meta = JSON.parse(readFileSync(metaFile, 'utf8')) as EsbuildMeta;
    const code = readFileSync(outFile, 'utf8');
    return {
      code,
      meta,
      outFile,
      cleanup: () => rmSync(dir, { recursive: true, force: true }),
    };
  } catch (err) {
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }
}

describe('@leviro/toolkit-pdf browser bundle isolation', () => {
  it('platform=browser bundle of @leviro/toolkit-pdf never resolves or contains sharp or node-sharp', async () => {
    const bundle = bundleForBrowser("export * from '@leviro/toolkit-pdf';\n");
    try {
      const inputs = Object.keys(bundle.meta.inputs);
      const sharpInputs = inputs.filter(
        (file) => file.includes('node-sharp') || /(?:^|\/)sharp(?:\/|$)/.test(file),
      );
      expect(
        sharpInputs,
        `browser bundle pulled in sharp/node-sharp: ${sharpInputs.join(', ')}`,
      ).toEqual([]);

      const allImportPaths = [
        ...Object.values(bundle.meta.inputs).flatMap((entry) =>
          (entry.imports ?? []).map((imp) => imp.path),
        ),
        ...Object.values(bundle.meta.outputs).flatMap((entry) =>
          (entry.imports ?? []).map((imp) => imp.path),
        ),
      ];
      const sharpImports = allImportPaths.filter(
        (spec) => spec === 'sharp' || spec.includes('node-sharp'),
      );
      expect(
        sharpImports,
        `browser bundle attempted to import sharp/node-sharp: ${sharpImports.join(', ')}`,
      ).toEqual([]);

      expect(bundle.code).not.toMatch(/SHARP_SPECIFIER/);
      expect(bundle.code).not.toMatch(/=\s*["']sharp["']/);
      expect(bundle.code).not.toMatch(/\b(?:import|require)\s*\([^)]*sharp[^)]*\)/);
      expect(bundle.code).not.toMatch(/\bchild_process\b/);

      // Runtime check: the browser bundle still throws typed ENGINE_MISSING
      // when an engine is needed and none was injected.
      const bundled = (await import(pathToFileURL(bundle.outFile).href)) as {
        rasterWithinBudget: (input: Uint8Array) => Promise<unknown>;
      };
      const rotated = buildJpeg({ width: 8, height: 6, orientation: 6 });
      await expect(bundled.rasterWithinBudget(rotated)).rejects.toMatchObject({
        code: 'ENGINE_MISSING',
      });
    } finally {
      bundle.cleanup();
    }
  });
});
