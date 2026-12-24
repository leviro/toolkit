/**
 * Tests for the license gate — allowlist evaluation, multi-version handling,
 * fail-closed payload checks, and direct + transitive lockfile coverage.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkCoverage,
  evaluateLicenses,
  extractLockfileGraph,
  extractWorkspaceDependencies,
  isNonMatchingOptionalPlatformPackage,
} from './license-check.mjs';

const pkg = (name, license, version = '1.0.0') => ({
  name,
  license,
  versions: [version],
  paths: [`/x/node_modules/${name}`],
});

test('an MIT dependency passes', () => {
  const { problems, packageCount } = evaluateLicenses({
    MIT: [pkg('left-pad', 'MIT')],
  });
  assert.deepEqual(problems, []);
  assert.equal(packageCount, 1);
});

test('a GPL dependency is banned', () => {
  const { problems } = evaluateLicenses({
    'GPL-3.0-or-later': [pkg('copier', 'GPL-3.0-or-later')],
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /banned license GPL-3\.0-or-later/);
});

test('AGPL, LGPL, SSPL and CC-BY-NC are banned', () => {
  for (const lic of ['AGPL-3.0-only', 'LGPL-3.0-or-later', 'SSPL-1.0', 'CC-BY-NC-4.0']) {
    const { problems } = evaluateLicenses({ [lic]: [pkg('p', lic)] });
    assert.equal(problems.length, 1, lic);
    assert.match(problems[0], /banned/, lic);
  }
});

test('BSL and Business Source licenses are banned (time-delayed OSS is not OSS here)', () => {
  for (const lic of ['BSL-1.1', 'BUSL-1.1', 'Business Source License 1.1']) {
    const { problems } = evaluateLicenses({ [lic]: [pkg('p', lic)] });
    assert.equal(problems.length, 1, lic);
    assert.match(problems[0], /banned/, lic);
  }
});

test('PSF-2.0 passes (argparse admission, LICENSE-POLICY §3.2 obligations)', () => {
  const { problems } = evaluateLicenses({
    'PSF-2.0': [pkg('argparse', 'PSF-2.0', '3.0.5')],
  });
  assert.deepEqual(problems, []);
});

test('the legacy Python-2.0 SPDX alias passes (argparse declares it in package.json)', () => {
  const { problems } = evaluateLicenses({
    'Python-2.0': [pkg('argparse', 'Python-2.0', '3.0.5')],
  });
  assert.deepEqual(problems, []);
});

test('UNLICENSED is banned, not merely unlisted', () => {
  const { problems } = evaluateLicenses({ UNLICENSED: [pkg('p', 'UNLICENSED')] });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /banned/);
});

test('a GPL inside a dual licence is still caught when not on the allowlist', () => {
  const { problems } = evaluateLicenses({
    '(GPL-2.0 OR MIT)': [pkg('sneaky', '(GPL-2.0 OR MIT)')],
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /not on allowlist/);
});

test('an audited dual-licence election passes', () => {
  const { problems } = evaluateLicenses({
    '(MIT OR GPL-3.0-or-later)': [pkg('jszip-like', '(MIT OR GPL-3.0-or-later)')],
  });
  assert.deepEqual(problems, []);
});

test('a missing license field is UNKNOWN, not a silent pass', () => {
  const { problems, packageCount } = evaluateLicenses({
    UNKNOWN: [{ name: 'mystery', versions: ['2.0.0'], paths: [] }],
  });
  assert.equal(packageCount, 1);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /UNKNOWN license/);
});

test('an explicit UNKNOWN/NONE license string is flagged', () => {
  const { problems } = evaluateLicenses({
    UNKNOWN: [pkg('u', 'UNKNOWN')],
    NONE: [pkg('n', 'NONE')],
  });
  assert.equal(problems.length, 2);
});

test('a proprietary licence string is not on the allowlist', () => {
  const { problems } = evaluateLicenses({
    'SEE LICENSE IN LICENSE.txt': [pkg('closed', 'SEE LICENSE IN LICENSE.txt')],
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /not on allowlist/);
});

test('multiple versions of one package are audited separately, including within one license entry', () => {
  const { problems, packageCount, keys } = evaluateLicenses({
    MIT: [
      {
        name: 'marked',
        license: 'MIT',
        versions: ['9.1.6', '17.0.6'],
        paths: ['/x/a', '/x/b'],
      },
      pkg('dual', 'MIT', '1.0.0'),
    ],
    'GPL-3.0-only': [pkg('dual', 'GPL-3.0-only', '2.0.0')],
  });
  assert.equal(packageCount, 4);
  assert.ok(keys.has('marked@9.1.6'));
  assert.ok(keys.has('marked@17.0.6'));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /dual@2\.0\.0/);
});

test('an empty payload FAILS CLOSED — zero audited packages is not a pass', () => {
  const { problems, packageCount } = evaluateLicenses({});
  assert.equal(packageCount, 0);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /zero packages/);
});

test('a malformed payload fails closed', () => {
  for (const bad of [null, 'not-an-object', 42, [pkg('a', 'MIT')]]) {
    const { problems } = evaluateLicenses(bad);
    assert.equal(problems.length, 1, String(bad));
    assert.match(problems[0], /malformed audit payload/);
  }
});

test('an all-non-array payload yields zero packages and fails', () => {
  const { problems } = evaluateLicenses({ MIT: 'oops', ISC: 5 });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /zero packages/);
});

test('non-array license groups are skipped, not crashed on', () => {
  const { problems } = evaluateLicenses({ MIT: 'not-an-array', ISC: [pkg('ok', 'ISC')] });
  assert.deepEqual(problems, []);
});

test('a realistic mixed payload reports exactly the violations', () => {
  const { problems, packageCount } = evaluateLicenses({
    MIT: [pkg('a', 'MIT'), pkg('b', 'MIT', '0.9.0')],
    ISC: [pkg('c', 'ISC')],
    'GPL-3.0-or-later': [pkg('d', 'GPL-3.0-or-later')],
    WTFPL: [pkg('e', 'WTFPL')],
    UNKNOWN: [{ name: 'f', versions: ['1.0.0'], paths: [] }],
  });
  assert.equal(packageCount, 6);
  assert.equal(problems.length, 3);
  const text = problems.join('\n');
  assert.match(text, /d@1\.0\.0: banned license GPL-3\.0-or-later/);
  assert.match(text, /e@1\.0\.0: WTFPL not on allowlist/);
  assert.match(text, /f@1\.0\.0: UNKNOWN license/);
});

// --- Direct + transitive coverage across importers, packages, snapshots ---

const LOCK = `importers:

  .:
    devDependencies:
      '@biomejs/biome':
        specifier: ^2.6.11
        version: 2.6.11
      vitest:
        specifier: ^4.1.12
        version: 4.1.12(yaml@2.9.1)

  packages/core:
    dependencies:
      whatwg-mimetype:
        specifier: 4.0.0
        version: 4.0.0

  packages/text:
    dependencies:
      '@leviro/toolkit-core':
        specifier: workspace:*
        version: link:../core
      whatwg-mimetype:
        specifier: 4.0.0
        version: 4.0.0

packages:

  '@biomejs/biome@2.6.11':
    resolution: {integrity: sha512-x}

  '@biomejs/cli-darwin-arm64@2.6.11':
    resolution: {integrity: sha512-x}
    cpu: [arm64]
    os: [darwin]

  '@biomejs/cli-linux-x64@2.6.11':
    resolution: {integrity: sha512-x}
    cpu: [x64]
    os: [linux]
    libc: [glibc]

  '@colors/colors@1.5.0':
    resolution: {integrity: sha512-x}

  'argparse@3.0.5':
    resolution: {integrity: sha512-x}

  'vitest@4.1.12':
    resolution: {integrity: sha512-x}

  'whatwg-mimetype@4.0.0':
    resolution: {integrity: sha512-x}

snapshots:

  '@biomejs/biome@2.6.11':
    optionalDependencies:
      '@biomejs/cli-darwin-arm64': 2.6.11
      '@biomejs/cli-linux-x64': 2.6.11

  '@biomejs/cli-darwin-arm64@2.6.11':
    optional: true

  '@biomejs/cli-linux-x64@2.6.11':
    optional: true

  '@colors/colors@1.5.0':
    optional: true

  'argparse@3.0.5': {}

  'vitest@4.1.12(yaml@2.9.1)':
    dependencies:
      argparse: 3.0.5
    optionalDependencies:
      '@colors/colors': 1.5.0

  'whatwg-mimetype@4.0.0': {}
`;

const LINUX_HOST = { platform: 'linux', arch: 'x64', libc: 'glibc' };
const DARWIN_HOST = { platform: 'darwin', arch: 'arm64', libc: null };

test('extractWorkspaceDependencies parses importers and their direct deps', () => {
  const importers = extractWorkspaceDependencies(LOCK);
  assert.deepEqual([...importers.keys()], ['.', 'packages/core', 'packages/text']);
  assert.deepEqual(importers.get('.'), [
    { name: '@biomejs/biome', version: '2.6.11', kind: 'devDependencies' },
    { name: 'vitest', version: '4.1.12(yaml@2.9.1)', kind: 'devDependencies' },
  ]);
  assert.deepEqual(importers.get('packages/text'), [
    { name: '@leviro/toolkit-core', version: 'link:../core', kind: 'dependencies' },
    { name: 'whatwg-mimetype', version: '4.0.0', kind: 'dependencies' },
  ]);
});

test('coverage passes when direct and transitive non-excluded deps are audited', () => {
  const audited = {
    names: new Set([
      '@biomejs/biome',
      '@biomejs/cli-linux-x64',
      '@colors/colors',
      'argparse',
      'vitest',
      'whatwg-mimetype',
    ]),
    keys: new Set([
      '@biomejs/biome@2.6.11',
      '@biomejs/cli-linux-x64@2.6.11',
      '@colors/colors@1.5.0',
      'argparse@3.0.5',
      'vitest@4.1.12',
      'whatwg-mimetype@4.0.0',
    ]),
  };
  assert.deepEqual(checkCoverage(LOCK, audited, LINUX_HOST), []);
});

test('coverage fails when a transitive dependency vanishes from the audit', () => {
  const audited = {
    names: new Set([
      '@biomejs/biome',
      '@biomejs/cli-linux-x64',
      '@colors/colors',
      'vitest',
      'whatwg-mimetype',
    ]),
    keys: new Set([
      '@biomejs/biome@2.6.11',
      '@biomejs/cli-linux-x64@2.6.11',
      '@colors/colors@1.5.0',
      'vitest@4.1.12',
      'whatwg-mimetype@4.0.0',
    ]),
  };
  const problems = checkCoverage(LOCK, audited, LINUX_HOST);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /transitive package argparse@3\.0\.5 missing/);
});

test('coverage fails when a matching-platform optional package or non-platform optional package is missing', () => {
  const audited = {
    names: new Set(['@biomejs/biome', 'argparse', 'vitest', 'whatwg-mimetype']),
    keys: new Set([
      '@biomejs/biome@2.6.11',
      'argparse@3.0.5',
      'vitest@4.1.12',
      'whatwg-mimetype@4.0.0',
    ]),
  };
  const problems = checkCoverage(LOCK, audited, LINUX_HOST);
  assert.equal(problems.length, 2);
  assert.match(problems.join('\n'), /@biomejs\/cli-linux-x64@2\.6\.11 missing/);
  assert.match(problems.join('\n'), /@colors\/colors@1\.5\.0 missing/);

  // On darwin arm64, cli-darwin-arm64 is mandatory while cli-linux-x64 is excluded.
  const darwinProblems = checkCoverage(LOCK, audited, DARWIN_HOST);
  assert.match(darwinProblems.join('\n'), /@biomejs\/cli-darwin-arm64@2\.6\.11 missing/);
  assert.doesNotMatch(darwinProblems.join('\n'), /cli-linux-x64/);
});

test('non-optional platform package is NOT excluded even if os/cpu differs', () => {
  assert.equal(
    isNonMatchingOptionalPlatformPackage(
      { os: ['darwin'], cpu: ['arm64'] },
      { optionalOnly: false },
      LINUX_HOST,
    ),
    false,
  );
  assert.equal(
    isNonMatchingOptionalPlatformPackage(
      { os: ['darwin'], cpu: ['arm64'] },
      { optionalOnly: true },
      LINUX_HOST,
    ),
    true,
  );
  assert.equal(
    isNonMatchingOptionalPlatformPackage(
      { os: ['linux'], cpu: ['x64'], libc: ['musl'] },
      { optionalOnly: true },
      LINUX_HOST,
    ),
    true,
  );
});

test('coverage fails when a second resolved version of a package is missing from the audit', () => {
  const multiLock = `importers:
  .:
    devDependencies:
      marked:
        specifier: ^17.0.0
        version: 17.0.6

packages:
  'marked@9.1.6':
    resolution: {integrity: sha512-a}
  'marked@17.0.6':
    resolution: {integrity: sha512-b}

snapshots:
  'marked@9.1.6': {}
  'marked@17.0.6': {}
`;
  const audited = {
    names: new Set(['marked']),
    keys: new Set(['marked@17.0.6']),
  };
  const problems = checkCoverage(multiLock, audited, LINUX_HOST);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /transitive package marked@9\.1\.6 missing/);
});

test('coverage fails when a workspace dep is missing from the audit', () => {
  const audited = new Set([
    '@biomejs/biome',
    '@biomejs/cli-linux-x64',
    '@colors/colors',
    'argparse',
    'vitest',
  ]);
  const problems = checkCoverage(LOCK, audited, LINUX_HOST);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /packages\/core: dependency whatwg-mimetype missing/);
  assert.match(problems[1], /packages\/text: dependency whatwg-mimetype missing/);
});

test('coverage fails closed on a lockfile with no importers or missing packages section', () => {
  const noImporters = checkCoverage('settings:\n  autoInstallPeers: true\n', new Set(['x']));
  assert.equal(noImporters.length, 1);
  assert.match(noImporters[0], /no importers/);

  const noPackages = checkCoverage(
    `importers:
  packages/core:
    dependencies:
      whatwg-mimetype:
        specifier: 4.0.0
        version: 4.0.0
`,
    new Set(['whatwg-mimetype']),
  );
  assert.equal(noPackages.length, 1);
  assert.match(noPackages[0], /no packages section/);
});

test('coverage fails closed on broken snapshot -> packages reference', () => {
  const broken = `importers:
  .:
    devDependencies:
      a:
        specifier: 1.0.0
        version: 1.0.0
packages:
  'a@1.0.0':
    resolution: {integrity: sha512-a}
snapshots:
  'a@1.0.0':
    dependencies:
      ghost: 9.9.9
`;
  const problems = checkCoverage(
    broken,
    { names: new Set(['a', 'ghost']), keys: new Set(['a@1.0.0', 'ghost@9.9.9']) },
    LINUX_HOST,
  );
  assert.equal(problems.length, 1);
  assert.match(problems[0], /lockfile integrity gap: a@1\.0\.0 depends on ghost@9\.9\.9/);
});

test('extractLockfileGraph parses the real repo pnpm-lock.yaml cleanly', async () => {
  const { readFileSync } = await import('node:fs');
  const lock = readFileSync(new URL('../pnpm-lock.yaml', import.meta.url), 'utf8');
  const { importers, packages, snapshots } = extractLockfileGraph(lock);
  assert.ok(importers.size >= 10);
  assert.ok(packages.size >= 250);
  assert.ok(snapshots.size >= 250);
});

test('the real lockfile and the real audit agree on direct and transitive coverage', async () => {
  const { execFileSync } = await import('node:child_process');
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const root = fileURLToPath(new URL('..', import.meta.url));
  const out = execFileSync('pnpm', ['licenses', 'list', '--json'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const data = JSON.parse(out.slice(out.indexOf('{')));
  const { problems, names, keys } = evaluateLicenses(data);
  assert.deepEqual(problems, []);
  assert.ok(keys.size > 100, `expected a real audit, got ${keys.size} packages`);
  const lock = readFileSync(new URL('../pnpm-lock.yaml', import.meta.url), 'utf8');
  const coverage = checkCoverage(lock, { names, keys });
  assert.deepEqual(coverage, [], `coverage gaps: ${coverage.join('; ')}`);
});
