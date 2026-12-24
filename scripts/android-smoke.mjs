#!/usr/bin/env node
/**
 * Opt-in Android runtime smoke harness (ARM64 / ARMv7).
 *
 * Builds a self-contained CommonJS bundle from the packed toolkit tarballs
 * that exercises pure core/text/data/documents-xlsx/image-root/pdf-root/
 * audio/video/utils paths (no optional peers), then executes it on a supplied
 * Android Node runtime. Nothing is fetched from the network beyond local
 * npm cache installs of the tarballs themselves.
 *
 * Runner options:
 * - `ANDROID_RUNNER=/path/to/wrapper` — executable invoked with the bundle
 *   path as its argument (a wrapper can use adb, emulator tooling, or an
 *   embedded Node runtime).
 * - `ANDROID_ADB_SERIAL=<serial>` — use `adb -s <serial>` (or plain `adb` if
 *   unset) to push the bundle to `/data/local/tmp/` and execute it with
 *   `ANDROID_NODE_BIN` (default `node`, e.g. Termux's `node`).
 *
 * Exit codes: 0 pass, 1 failure, 2 skipped/unverified because no compatible
 * Android runtime/device is available.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const sh = (cmd, args, opts) =>
  execFileSync(cmd, args, { encoding: 'utf8', stdio: 'pipe', ...opts });

function skip(message) {
  console.log(`android-smoke: SKIPPED/UNVERIFIED (${message})`);
  process.exit(2);
}

const runner = process.env.ANDROID_RUNNER;
const adbSerial = process.env.ANDROID_ADB_SERIAL ?? '';
const nodeBin = process.env.ANDROID_NODE_BIN ?? 'node';

if (!runner) {
  try {
    const devices = sh('adb', ['devices'], { stdio: 'pipe' });
    const connected = devices
      .split(/\r?\n/)
      .slice(1)
      .some((line) => /\tdevice$/.test(line.trim()));
    if (!connected) skip('no Android device/emulator connected via adb');
  } catch {
    skip('adb unavailable and ANDROID_RUNNER not set');
  }
}

const packDir = mkdtempSync(join(tmpdir(), 'toolkit-android-pack-'));
const work = mkdtempSync(join(tmpdir(), 'toolkit-android-'));
try {
  sh('pnpm', ['-r', 'pack', '--pack-destination', packDir], { cwd: ROOT, stdio: 'pipe' });
  const tarballs = readdirSync(packDir).filter((f) => f.endsWith('.tgz'));
  const packageNames = [
    'core',
    'text',
    'data',
    'documents',
    'image',
    'pdf',
    'audio',
    'video',
    'utils',
  ];
  const tgz = [];
  for (const name of packageNames) {
    const match = tarballs.find((f) => f.startsWith(`leviro-toolkit-${name}-`));
    if (!match) {
      console.error(`android-smoke: FAIL (tarball for ${name} not found — run pnpm build first)`);
      process.exit(1);
    }
    tgz.push(join(packDir, match));
  }
  const app = join(work, 'app');
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'android-app', private: true }));
  sh(
    'npm',
    [
      'install',
      '--prefer-offline',
      '--no-audit',
      '--no-fund',
      '--omit=optional',
      '--loglevel=error',
      ...tgz,
    ],
    { cwd: app },
  );
  copyFileSync(
    join(ROOT, 'packages', 'pdf', 'test', 'fixtures', 'native.pdf'),
    join(app, 'native.pdf'),
  );
  writeFileSync(
    join(app, 'entry.cjs'),
    `const assert = require('node:assert');
const { readFileSync } = require('node:fs');
const core = require('@leviro/toolkit-core');
const text = require('@leviro/toolkit-text');
const data = require('@leviro/toolkit-data');
const docs = require('@leviro/toolkit-documents');
const xlsx = require('@leviro/toolkit-documents/xlsx');
const image = require('@leviro/toolkit-image');
const pdf = require('@leviro/toolkit-pdf');
const audio = require('@leviro/toolkit-audio');
const video = require('@leviro/toolkit-video');
const utils = require('@leviro/toolkit-utils');

(async () => {
  assert.equal(core.sniffFormat(new TextEncoder().encode('%PDF-1.7')).category, 'pdf');
  assert.equal(text.removeTashkeel('السَّلَامُ'), 'السلام');
  assert.equal(data.formatJson('{"a":1}', { minify: true }), '{"a":1}');
  const xlsxBytes = docs.buildXlsx(['k'], [['v']]);
  assert.equal((await xlsx.parseXlsx(xlsxBytes)).rows[0].k, 'v');
  assert.equal(image.computeResize({ width: 100, height: 50 }, { width: 50, mode: 'fit' }).width, 50);
  const bytes = new Uint8Array(readFileSync('native.pdf'));
  const info = await pdf.inspectPdf(await pdf.mergePdf([bytes, bytes]));
  assert.ok(info.pageCount >= 2);
  assert.ok(audio.trimAudio({ startSec: 0, durationSec: 2 }).args.length >= 3);
  assert.ok(video.muteVideo().args.includes('-an'));
  assert.equal(utils.calculateAge('2000-01-01', '2026-01-01').years, 26);
  console.log('ANDROID SMOKE OK platform=' + process.platform + ' arch=' + process.arch + ' node=' + process.version);
})().catch((e) => { console.error(e); process.exit(1); });
`,
  );
  sh(
    join(ROOT, 'node_modules', 'esbuild', 'bin', 'esbuild'),
    [
      'entry.cjs',
      '--bundle',
      '--platform=node',
      '--format=cjs',
      '--target=node20',
      '--outfile=android-smoke.cjs',
    ],
    { cwd: app, stdio: 'pipe' },
  );
  const bundle = join(app, 'android-smoke.cjs');

  let out;
  if (runner) {
    out = sh(runner, [bundle]);
  } else {
    const adbArgs = adbSerial ? ['-s', adbSerial] : [];
    const remote = `/data/local/tmp/toolkit-android-smoke-${process.pid}.cjs`;
    sh('adb', [...adbArgs, 'push', bundle, remote]);
    try {
      out = sh('adb', [...adbArgs, 'shell', nodeBin, remote]);
    } finally {
      try {
        sh('adb', [...adbArgs, 'shell', 'rm', '-f', remote]);
      } catch {}
    }
  }
  if (!out.includes('ANDROID SMOKE OK')) {
    console.error(`android-smoke: FAIL (unexpected output)\n${out}`);
    process.exitCode = 1;
  } else {
    console.log(out.trim());
    console.log('android-smoke: PASS');
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`android-smoke: FAIL\n${message.slice(0, 2000)}`);
  process.exitCode = 1;
} finally {
  rmSync(packDir, { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
}
