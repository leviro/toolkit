#!/usr/bin/env node
/**
 * Node SEA (single-executable application) feasibility harness.
 *
 * Verifies the PACKED @leviro/toolkit-pdf tarball (with its workspace
 * dependencies) works inside a real Node single-executable: the consumer is
 * esbuild-bundled to one CJS file, then injected into a copy of the local
 * `node` binary with postject, exactly per Node's SEA docs.
 *
 * Scope and honesty:
 * - This is a FEASIBILITY harness, not a support promise. Node's SEA is
 *   experimental and its entry point must be CommonJS; the ESM build is not
 *   injectable. SEA consumers use `require('@leviro/toolkit-pdf')` inside
 *   their bundle — the path this harness proves.
 * - The produced executable embeds the Node runtime (tens of MB) and is a
 *   local artifact only; nothing here is published.
 * - postject is a dev-only injection tool (MIT); it is not a dependency of
 *   any published package.
 *
 * Exit codes: 0 = feasible and verified, 1 = failure, 2 = skipped
 * (no local node binary / postject unavailable — e.g. sandboxes).
 */
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const sh = (cmd, args, opts) =>
  execFileSync(cmd, args, { encoding: 'utf8', stdio: 'pipe', ...opts });

const postjectBin = join(ROOT, 'node_modules', '.bin', 'postject');
if (!existsSync(postjectBin)) {
  console.log('sea-verify: SKIPPED (postject not installed — run pnpm install)');
  process.exit(2);
}

// Pack the workspace tarballs.
const packDir = mkdtempSync(join(tmpdir(), 'toolkit-sea-pack-'));
sh('pnpm', ['-r', 'pack', '--pack-destination', packDir], { cwd: ROOT, stdio: 'pipe' });
const tarballs = readdirSync(packDir).filter((f) => f.endsWith('.tgz'));
const coreTgz = join(packDir, tarballs.find((f) => f.startsWith('leviro-toolkit-core-')) ?? '');
const imageTgz = join(packDir, tarballs.find((f) => f.startsWith('leviro-toolkit-image-')) ?? '');
const pdfTgz = join(packDir, tarballs.find((f) => f.startsWith('leviro-toolkit-pdf-')) ?? '');
if (!existsSync(coreTgz) || !existsSync(imageTgz) || !existsSync(pdfTgz)) {
  console.error('sea-verify: FAIL (tarballs not found — run pnpm build first)');
  process.exit(1);
}

const work = mkdtempSync(join(tmpdir(), 'toolkit-sea-'));
try {
  // 1. Consumer project installed from the packed tarballs.
  mkdirSync(join(work, 'app'));
  const app = join(work, 'app');
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'sea-app', private: true }));
  copyFileSync(
    join(ROOT, 'packages', 'pdf', 'test', 'fixtures', 'native.pdf'),
    join(app, 'native.pdf'),
  );
  writeFileSync(
    join(app, 'entry.cjs'),
    `const { mergePdf, inspectPdf, parsePageRanges } = require('@leviro/toolkit-pdf');
const { readFileSync } = require('node:fs');
(async () => {
  const bytes = new Uint8Array(readFileSync('native.pdf'));
  const merged = await mergePdf([bytes, bytes]);
  const info = await inspectPdf(merged);
  if (!(info.pageCount >= 2)) throw new Error('page count wrong: ' + info.pageCount);
  if (JSON.stringify(parsePageRanges('1-2', { pageCount: 3 })) !== '[0,1]') throw new Error('ranges wrong');
  console.log('SEA OK pages=' + info.pageCount);
})().catch((e) => { console.error(e); process.exit(1); });
`,
  );
  sh('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error', coreTgz, imageTgz, pdfTgz], {
    cwd: app,
  });

  // 2. Bundle the consumer to a single CJS file (SEA accepts CJS entries).
  sh(
    join(ROOT, 'node_modules', 'esbuild', 'bin', 'esbuild'),
    [
      'entry.cjs',
      '--bundle',
      '--platform=node',
      '--format=cjs',
      '--target=node24',
      '--outfile=bundle.cjs',
    ],
    { cwd: app, stdio: 'pipe' },
  );

  // 3. SEA prep + injection into a copy of the node binary.
  writeFileSync(
    join(app, 'sea-config.json'),
    JSON.stringify({
      main: 'bundle.cjs',
      output: 'sea-prep.bin',
      disableExperimentalSEAWarning: true,
      useSnapshot: false,
    }),
  );
  sh(process.execPath, ['--experimental-sea-config', 'sea-config.json'], {
    cwd: app,
    stdio: 'pipe',
  });

  const nodeBin = join(work, 'pdf-sea');
  copyFileSync(process.execPath, nodeBin);
  sh('chmod', ['+w', nodeBin]);

  // The sentinel fuse is a version-specific hash baked into the node
  // binary (documented constant, also present as a string in the binary
  // itself). Extract it so the harness tracks whatever node runs it.
  let fuse = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';
  try {
    const strings = sh('strings', [process.execPath]);
    const m = /NODE_SEA_FUSE_[a-f0-9]+/.exec(strings);
    if (m) fuse = m[0];
  } catch {
    // No `strings` on this box — the documented constant stands.
  }
  sh(postjectBin, [nodeBin, 'NODE_SEA_BLOB', join(app, 'sea-prep.bin'), '--sentinel-fuse', fuse], {
    stdio: 'pipe',
  });

  // 4. Run the executable.
  const out = sh(nodeBin, [], { cwd: app });
  console.log(`sea-verify: ${out.trim()}`);
  console.log(
    'sea-verify: PASS (packed tarball → esbuild CJS bundle → Node SEA executable; ESM SEA remains unsupported upstream)',
  );
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  // postject refuses on some sandboxes/locked binaries: report as skipped
  // only for the known fuse/permission classes, fail otherwise.
  if (/permission denied|operation not permitted/i.test(message)) {
    console.log(`sea-verify: SKIPPED (${message.split('\n')[0]})`);
    process.exit(2);
  }
  console.error(`sea-verify: FAIL\n${message}`);
  process.exitCode = 1;
} finally {
  rmSync(packDir, { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
}
