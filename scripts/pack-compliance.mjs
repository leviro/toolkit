#!/usr/bin/env node
/**
 * Packed-artifact license compliance gate.
 *
 * LICENSE-POLICY §3.1 requires THIRD_PARTY_NOTICES.md to ship inside every
 * published tarball that carries third-party code in its bundle. This gate
 * enforces that against the ACTUAL packed artifacts, not the working tree:
 *
 *   1. Packs every publishable package with `pnpm pack`.
 *   2. Every tarball must contain `LICENSE` and `README.md`.
 *   3. A package with non-workspace runtime dependencies must contain
 *      `THIRD_PARTY_NOTICES.md`, it must name every direct dependency, and
 *      it must carry the exact copyright/license markers of the whole
 *      bundled closure (EXPECTED_NOTICES below — explicit and reviewable;
 *      a missing or renamed attribution fails the gate).
 *   4. The repository root must carry `NOTICE` and `THIRD_PARTY_NOTICES.md`
 *      — the channel for redistributions that are not npm tarballs (esbuild
 *      SEA bundles, vendored copies) which ship with the repository.
 *
 * Fail-closed: anything unidentified or missing fails the gate; no
 * unidentified license is approved here or anywhere (LICENSE-POLICY §2).
 *
 * Run `pnpm build` first (dist must exist to be packed).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const PACKAGES_DIR = join(ROOT, 'packages');

/**
 * Exact attribution + license-text markers each package's bundled
 * THIRD_PARTY_NOTICES.md must carry. Keyed by package name; the markers are
 * strings that appear verbatim in the notices (copyright lines, license
 * identifiers, version pins). Keep in sync with THIRD_PARTY_NOTICES.md and
 * the per-package notices files — this gate fails if they drift.
 */
const EXPECTED_NOTICES = {
  '@leviro/toolkit-data': [
    // js-yaml — MIT, exact installed LICENSE variant
    'js-yaml',
    '5.6.1',
    '(The MIT License)',
    'Copyright (C) 2011-2015 by Vitaly Puzrin',
    // argparse — PSF-2.0, full text + PSF copyright notice (§3.2)
    'argparse',
    '3.0.5',
    'PYTHON SOFTWARE FOUNDATION LICENSE VERSION 2',
    'Copyright (c) 2001',
    'Python Software Foundation',
    // fast-xml-parser closure — MIT, per-package exact attributions
    'fast-xml-parser',
    '5.12.1',
    'Copyright (c) 2017 Amit Kumar Gupta',
    'fast-xml-builder',
    '1.3.2',
    'strnum',
    '2.5.1',
    'Copyright (c) 2021 Natural Intelligence',
    'anynum',
    '1.0.1',
    'is-unsafe',
    '2.0.3',
    'xml-naming',
    '0.3.1',
    'path-expression-matcher',
    '1.6.2',
    'Copyright (c) 2024',
    // @nodable/entities — upstream-verified MIT
    '@nodable/entities',
    '3.1.0',
    'Copyright (c) 2026 Nodable',
    'v3.1.0',
    // generic MIT text
    'MIT License',
  ],
  '@leviro/toolkit-pdf': [
    // pdf-lib — MIT, exact installed attribution
    'pdf-lib',
    '1.17.1',
    'Copyright (c) 2019 Andrew Dillon',
    // closure
    '@pdf-lib/standard-fonts',
    '1.0.0',
    'Copyright (c) 2018 Andrew Dillon',
    '@pdf-lib/upng',
    '1.0.1',
    'Copyright (c) 2017 Photopea',
    'pako',
    '1.0.11',
    'Vitaly Puzrin and Andrei Tuputcyn',
    // pako declares "(MIT AND Zlib)" — BOTH license texts AND both copyright
    // attributions must ship (zlib: Jean-loup Gailly and Mark Adler).
    '(MIT AND Zlib)',
    'This software is provided',
    'Altered source versions must be plainly marked as such',
    'Jean-loup Gailly and Mark Adler',
    // tslib — 0BSD
    'tslib',
    '1.14.1',
    'Copyright (c) Microsoft Corporation',
    'Permission to use, copy, modify, and/or distribute this software',
    // generic MIT text
    'MIT License',
  ],
  '@leviro/toolkit-documents': [
    // Direct deps (external, not inlined — notices still ship per §3.1).
    'pdf-lib',
    '1.17.1',
    'Copyright (c) 2019 Andrew Dillon',
    '@pdf-lib/fontkit',
    '1.1.1',
    // fontkit ships no LICENSE file; the record must say so honestly.
    'ships **no LICENSE file**',
    'fflate',
    '0.8.4',
    'Copyright (c) 2026 Arjun Barrett',
    // pdf-lib closure (installs alongside the package)
    '@pdf-lib/standard-fonts',
    '1.0.0',
    'Copyright (c) 2018 Andrew Dillon',
    '@pdf-lib/upng',
    '1.0.1',
    'Copyright (c) 2017 Photopea',
    'pako',
    '1.0.11',
    'Vitaly Puzrin and Andrei Tuputcyn',
    // pako declares "(MIT AND Zlib)" — BOTH texts + both attributions.
    '(MIT AND Zlib)',
    'This software is provided',
    'Altered source versions must be plainly marked as such',
    'Jean-loup Gailly and Mark Adler',
    // tslib — 0BSD
    'tslib',
    '1.14.1',
    'Copyright (c) Microsoft Corporation',
    'Permission to use, copy, modify, and/or distribute this software',
    // generic MIT text
    'MIT License',
  ],
};

function discoverPublishable() {
  const out = [];
  for (const entry of readdirSync(PACKAGES_DIR)) {
    const dir = join(PACKAGES_DIR, entry);
    const pkgPath = join(dir, 'package.json');
    let pkg;
    try {
      pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    } catch {
      continue;
    }
    if (pkg.private === true) continue;
    const thirdPartyDeps = Object.keys(pkg.dependencies ?? {}).filter(
      (name) => !name.startsWith('@leviro/'),
    );
    out.push({ name: pkg.name, dir, thirdPartyDeps });
  }
  return out;
}

function sh(cmd, args, opts) {
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: 'pipe', ...opts });
}

const failures = [];
const fail = (msg) => {
  failures.push(msg);
  console.error(`  FAIL: ${msg}`);
};

// --- root channel (non-tarball redistributions) -----------------------------
console.log('pack compliance: root notices');
for (const file of ['NOTICE', 'THIRD_PARTY_NOTICES.md']) {
  if (!existsSync(join(ROOT, file))) fail(`repository root is missing ${file}`);
}

// --- pack every publishable package ------------------------------------------
const work = mkdtempSync(join(tmpdir(), 'toolkit-compliance-'));
try {
  const packDir = join(work, 'packs');
  mkdirSync(packDir, { recursive: true });
  sh('pnpm', ['-r', 'pack', '--pack-destination', packDir], { cwd: ROOT });
  const tarballs = readdirSync(packDir).filter((f) => f.endsWith('.tgz'));

  for (const pkg of discoverPublishable()) {
    const tarball = tarballs.find((f) =>
      f.startsWith(`${pkg.name.replace('@', '').replace('/', '-')}-`),
    );
    if (!tarball) {
      fail(`${pkg.name}: no tarball produced by pnpm pack`);
      continue;
    }
    console.log(`pack compliance: ${pkg.name} (${tarball})`);

    const extractDir = join(work, pkg.name.replace(/[@/]/g, '_'));
    mkdirSync(extractDir, { recursive: true });
    sh('tar', ['-xzf', join(packDir, tarball), '-C', extractDir]);
    const listing = new Set(
      sh('tar', ['-tzf', join(packDir, tarball)])
        .split('\n')
        .map((l) => l.replace(/^package\//, '')),
    );
    if (!listing.has('package.json')) fail(`${pkg.name}: tarball is missing package.json`);

    // 1. Every tarball: LICENSE + README.
    for (const required of ['LICENSE', 'README.md']) {
      if (!listing.has(required)) fail(`${pkg.name}: tarball is missing ${required}`);
    }

    // 2. Third-party runtime deps → notices file, direct names, full markers.
    if (pkg.thirdPartyDeps.length > 0) {
      if (!listing.has('THIRD_PARTY_NOTICES.md')) {
        fail(
          `${pkg.name}: bundles third-party code (${pkg.thirdPartyDeps.join(', ')}) but the tarball carries no THIRD_PARTY_NOTICES.md`,
        );
        continue;
      }
      const notices = readFileSync(join(extractDir, 'package', 'THIRD_PARTY_NOTICES.md'), 'utf8');
      for (const dep of pkg.thirdPartyDeps) {
        if (!notices.includes(dep))
          fail(`${pkg.name}: notices do not attribute direct dependency ${dep}`);
      }
      for (const marker of EXPECTED_NOTICES[pkg.name] ?? []) {
        if (!notices.includes(marker)) {
          fail(`${pkg.name}: notices are missing the required attribution marker "${marker}"`);
        }
      }
      const expected = EXPECTED_NOTICES[pkg.name];
      if (!expected) {
        fail(
          `${pkg.name}: bundles third-party code but has no EXPECTED_NOTICES entry — add one (fail-closed)`,
        );
      }
    } else if (EXPECTED_NOTICES[pkg.name]) {
      // A package with no third-party deps must not carry stale expectations.
      fail(`${pkg.name}: has no third-party runtime deps but EXPECTED_NOTICES still lists it`);
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.error(`\npack compliance: FAIL (${failures.length} problem(s))`);
  process.exit(1);
}
console.log(
  '\npack compliance: PASS (tarballs carry LICENSE/README; third-party bundles carry exact attributions)',
);
