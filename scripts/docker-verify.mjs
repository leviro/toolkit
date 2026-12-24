#!/usr/bin/env node
/**
 * Docker verification for the packed artifacts.
 *
 * Installs the packed @leviro/toolkit-core, @leviro/toolkit-image and
 * @leviro/toolkit-pdf tarballs into a clean `node:<version>-slim` container
 * and runs the full binary pipeline (inspect → merge → split → organize)
 * against a real fixture — proving the published shape works in a pristine
 * Linux runtime with nothing from the workspace present.
 *
 * Requires a working Docker daemon. Exit codes: 0 = pass, 1 = failure,
 * 2 = skipped (no daemon — e.g. restricted local sandboxes; CI runners
 * have Docker and run this for real).
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const NODE_IMAGE = process.env.TOOLKIT_DOCKER_NODE ?? 'node:24-slim';
const sh = (cmd, args, opts) =>
  execFileSync(cmd, args, { encoding: 'utf8', stdio: 'pipe', ...opts });

try {
  sh('docker', ['info'], { stdio: 'pipe' });
} catch {
  console.log('docker-verify: SKIPPED (no Docker daemon reachable)');
  process.exit(2);
}

const packDir = mkdtempSync(join(tmpdir(), 'toolkit-docker-pack-'));
sh('pnpm', ['-r', 'pack', '--pack-destination', packDir], { cwd: ROOT, stdio: 'pipe' });
const tarballs = readdirSync(packDir).filter((f) => f.endsWith('.tgz'));
const coreTgz = tarballs.find((f) => f.startsWith('leviro-toolkit-core-'));
const imageTgz = tarballs.find((f) => f.startsWith('leviro-toolkit-image-'));
const pdfTgz = tarballs.find((f) => f.startsWith('leviro-toolkit-pdf-'));
if (!coreTgz || !imageTgz || !pdfTgz) {
  console.error('docker-verify: FAIL (tarballs not found — run pnpm build first)');
  process.exit(1);
}

const work = mkdtempSync(join(tmpdir(), 'toolkit-docker-'));
try {
  copyFileSync(join(packDir, coreTgz), join(work, 'core.tgz'));
  copyFileSync(join(packDir, imageTgz), join(work, 'image.tgz'));
  copyFileSync(join(packDir, pdfTgz), join(work, 'pdf.tgz'));
  copyFileSync(
    join(ROOT, 'packages', 'pdf', 'test', 'fixtures', 'native.pdf'),
    join(work, 'native.pdf'),
  );
  writeFileSync(
    join(work, 'check.mjs'),
    `import { mergePdf, splitPdf, organizePdf, inspectPdf, parsePageRanges } from '@leviro/toolkit-pdf';
import { readFileSync } from 'node:fs';
import assert from 'node:assert';

const bytes = new Uint8Array(readFileSync('native.pdf'));
const info = await inspectPdf(bytes);
assert.ok(info.pageCount >= 1, 'inspect');

const merged = await mergePdf([bytes, bytes]);
const mInfo = await inspectPdf(merged);
assert.equal(mInfo.pageCount, info.pageCount * 2, 'merge');

const parts = await splitPdf(merged, { chunkPages: 1 });
assert.equal(parts.length, mInfo.pageCount, 'split chunks');

const organized = await organizePdf(merged, { order: [1, 0] });
assert.equal((await inspectPdf(organized)).pageCount, 2, 'organize');

assert.deepEqual(parsePageRanges('1-3', { pageCount: 5 }), [0, 1, 2]);
console.log('docker check OK');
`,
  );
  writeFileSync(
    join(work, 'package.json'),
    JSON.stringify({ name: 'docker-check', private: true, type: 'module' }),
  );

  sh(
    'docker',
    [
      'run',
      '--rm',
      '-v',
      `${work}:/work:ro`,
      '-w',
      '/tmp/app',
      NODE_IMAGE,
      'sh',
      '-c',
      'mkdir -p /tmp/app && cp /work/core.tgz /work/image.tgz /work/pdf.tgz /work/native.pdf /work/package.json /work/check.mjs /tmp/app/ && cd /tmp/app && npm install --no-audit --no-fund --loglevel=error ./core.tgz ./image.tgz ./pdf.tgz && node check.mjs',
    ],
    { stdio: 'pipe' },
  );
  console.log(`docker-verify: PASS (packed tarballs verified in ${NODE_IMAGE})`);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`docker-verify: FAIL\n${message.slice(0, 2000)}`);
  process.exitCode = 1;
} finally {
  rmSync(packDir, { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
}
