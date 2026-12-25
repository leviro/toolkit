#!/usr/bin/env node
/**
 * Packed-artifact license compliance gate.
 *
 * LICENSE-POLICY §3.1 requires THIRD_PARTY_NOTICES.md to ship inside every
 * published tarball that carries third-party code in its bundle or runtime
 * dependency closure. This gate enforces that against the ACTUAL packed
 * artifacts, not the working tree:
 *
 *   1. Packs every publishable package with `pnpm pack`.
 *   2. Every tarball must contain `LICENSE` and `README.md`.
 *   3. A package with non-workspace runtime dependencies OR bundled
 *      (`tsup.config.ts` `noExternal`) third-party codecs must contain
 *      `THIRD_PARTY_NOTICES.md`, name every direct runtime/bundled third-party
 *      dependency, and carry the exact copyright/license markers of the whole
 *      closure (EXPECTED_NOTICES below — explicit and reviewable; a missing or
 *      renamed attribution fails the gate).
 *   4. The repository root must carry `NOTICE` and `THIRD_PARTY_NOTICES.md`
 *      — the channel for non-tarball redistributions.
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
import { pathToFileURL } from 'node:url';

const ROOT = resolve(import.meta.dirname, '..');
const PACKAGES_DIR = join(ROOT, 'packages');

/**
 * Internal markers that must never appear in a published tarball: internal
 * product names, private planning IDs/document names, agent instructions, or
 * local machine paths. Kept deliberately explicit and narrow so ordinary
 * technical uses of the word "plan" (for example an FFmpeg argument plan)
 * remain valid.
 */
export const INTERNAL_ARTIFACT_RULES = [
  { name: 'internal product name', pattern: /\blevix\b/i },
  { name: 'private plan identifier', pattern: /\b(?:PD|H|M)-\d{1,3}\b|\bG\d+-\d+\b/ },
  {
    name: 'internal planning document',
    pattern: /QUALITY-SECURITY|PACKAGE-MATRIX|DECISIONS\.md|planning pack|the plan approved/i,
  },
  { name: 'agent instruction reference', pattern: /AGENTS\.md|plan\.md/i },
  { name: 'local machine path', pattern: /\/home\/[A-Za-z0-9_.-]+|\/tmp\/opencode/ },
];

function walkFiles(dir, base = dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full, base));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

/** Scan an extracted package tree for internal-reference markers. */
export function findInternalArtifactLeaks(packageRoot) {
  const leaks = [];
  for (const file of walkFiles(packageRoot)) {
    const content = readFileSync(file, 'utf8');
    const rel = file.slice(packageRoot.length + 1);
    for (const rule of INTERNAL_ARTIFACT_RULES) {
      if (rule.pattern.test(content)) {
        leaks.push(`${rel}: ${rule.name}`);
      }
    }
  }
  return leaks;
}

/**
 * Exact attribution + license-text markers each package's shipped
 * THIRD_PARTY_NOTICES.md must carry. Keyed by package name; the markers are
 * strings that appear verbatim in the notices (copyright lines, license
 * identifiers, version pins, verified provenance). Keep in sync with
 * THIRD_PARTY_NOTICES.md and the per-package notices files — this gate fails
 * if they drift.
 */
export const EXPECTED_NOTICES = {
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
    // @pdf-lib/fontkit provenance (verified upstream foliojs/fontkit + Hopding/fontkit fork + integrity pin;
    // no fabricated copyright line for the fork).
    'https://github.com/foliojs/fontkit',
    'Copyright (c) 2014-present Devon Govett',
    'https://github.com/Hopding/fontkit',
    'Andrew Dillon',
    '873b05d23aecb9f0142fc3ebda593fd2a7d81c17',
    'sha512-KjMd7grNapIWS/Dm0gvfHEilSyAmeLvrEGVcqLGi0VYebuqqzTbgF29efCx7tvx+IEbG3zQciRSWl3GkUSvjZg==',
    '6dd0ae9209fce419b2ed76c97166863167b4df56d75fbe3c7f1d1e6e49c85867',
    // Embedded notices inside @pdf-lib/fontkit dist bundles
    'Copyright 2013 Google Inc.',
    'Apache License',
    'Version 2.0',
    'Copyright (c) 2012 Niklas von Hertzen',
    'Copyright Joyent, Inc.',
    // fflate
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

function extractBundledThirdPartyDeps(dir) {
  const tsupPath = join(dir, 'tsup.config.ts');
  if (!existsSync(tsupPath)) return [];
  const src = readFileSync(tsupPath, 'utf8');
  const match = /noExternal\s*:\s*\[([^\]]*)\]/s.exec(src);
  if (!match) return [];
  const out = [];
  for (const item of match[1].matchAll(/['"]([^'"]+)['"]/g)) {
    if (!item[1].startsWith('@leviro/')) out.push(item[1]);
  }
  return out;
}

export function discoverPublishable() {
  const out = [];
  for (const entry of readdirSync(PACKAGES_DIR).sort()) {
    const dir = join(PACKAGES_DIR, entry);
    const pkgPath = join(dir, 'package.json');
    let pkg;
    try {
      pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    } catch {
      continue;
    }
    if (pkg.private === true) continue;
    const runtimeThirdPartyDeps = Object.keys(pkg.dependencies ?? {}).filter(
      (name) => !name.startsWith('@leviro/'),
    );
    const bundledThirdPartyDeps = extractBundledThirdPartyDeps(dir);
    const thirdPartyDeps = [...new Set([...runtimeThirdPartyDeps, ...bundledThirdPartyDeps])];
    out.push({
      name: pkg.name,
      version: pkg.version,
      dir,
      runtimeThirdPartyDeps,
      bundledThirdPartyDeps,
      thirdPartyDeps,
    });
  }
  return out;
}

export function checkTarballCompliance({ pkg, listing, noticesContent }) {
  const failures = [];
  if (!listing.has('package.json')) failures.push(`${pkg.name}: tarball is missing package.json`);

  for (const required of ['LICENSE', 'README.md']) {
    if (!listing.has(required)) failures.push(`${pkg.name}: tarball is missing ${required}`);
  }

  if (pkg.thirdPartyDeps.length > 0) {
    if (!listing.has('THIRD_PARTY_NOTICES.md')) {
      failures.push(
        `${pkg.name}: ships/depends on third-party code (${pkg.thirdPartyDeps.join(', ')}) but the tarball carries no THIRD_PARTY_NOTICES.md`,
      );
      return failures;
    }
    const notices = noticesContent ?? '';
    for (const dep of pkg.thirdPartyDeps) {
      if (!notices.includes(dep)) {
        failures.push(`${pkg.name}: notices do not attribute third-party dependency ${dep}`);
      }
    }
    const expected = EXPECTED_NOTICES[pkg.name];
    if (!expected) {
      failures.push(
        `${pkg.name}: ships/depends on third-party code but has no EXPECTED_NOTICES entry — add one (fail-closed)`,
      );
    } else {
      for (const marker of expected) {
        if (!notices.includes(marker)) {
          failures.push(
            `${pkg.name}: notices are missing the required attribution marker "${marker}"`,
          );
        }
      }
    }
  } else if (EXPECTED_NOTICES[pkg.name]) {
    failures.push(
      `${pkg.name}: has no third-party runtime or bundled deps but EXPECTED_NOTICES still lists it`,
    );
  }
  return failures;
}

function sh(cmd, args, opts) {
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: 'pipe', ...opts });
}

function main() {
  const failures = [];
  const fail = (msg) => {
    failures.push(msg);
    console.error(`  FAIL: ${msg}`);
  };

  console.log('pack compliance: root notices');
  for (const file of ['NOTICE', 'THIRD_PARTY_NOTICES.md']) {
    if (!existsSync(join(ROOT, file))) fail(`repository root is missing ${file}`);
  }

  const work = mkdtempSync(join(tmpdir(), 'toolkit-compliance-'));
  try {
    const packDir = join(work, 'packs');
    mkdirSync(packDir, { recursive: true });
    sh('pnpm', ['-r', 'pack', '--pack-destination', packDir], { cwd: ROOT });
    const tarballs = readdirSync(packDir).filter((f) => f.endsWith('.tgz'));

    for (const pkg of discoverPublishable()) {
      // The exact name: "leviro-toolkit-" alone also starts the other packages.
      const expected = `${pkg.name.replace('@', '').replace('/', '-')}-${pkg.version}.tgz`;
      const tarball = tarballs.find((f) => f === expected);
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
      const noticesPath = join(extractDir, 'package', 'THIRD_PARTY_NOTICES.md');
      const noticesContent = existsSync(noticesPath)
        ? readFileSync(noticesPath, 'utf8')
        : undefined;
      for (const msg of checkTarballCompliance({ pkg, listing, noticesContent })) {
        fail(msg);
      }
      for (const leak of findInternalArtifactLeaks(join(extractDir, 'package'))) {
        fail(`${pkg.name}: tarball contains internal reference (${leak})`);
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
    '\npack compliance: PASS (tarballs carry LICENSE/README; third-party bundles/deps carry exact attributions; no internal references)',
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
