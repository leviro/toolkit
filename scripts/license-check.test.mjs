/**
 * Negative tests for the license gate — the gate that previously audited
 * nothing (it read `.licenses` off pnpm's license-keyed arrays, got undefined
 * for every package, and passed). Each fixture is a slice of real
 * `pnpm licenses list --json` shape: `{ [licenseId]: [ { name, license, versions } ] }`.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { checkCoverage, evaluateLicenses, extractWorkspaceDependencies } from './license-check.mjs';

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
  // The elected duals are explicit allowlist entries; an unlisted dual with a
  // GPL branch must fail, not sneak through the parenthesised string.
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

test('multiple versions of one package are audited separately', () => {
  const { problems, packageCount } = evaluateLicenses({
    MIT: [pkg('dual', 'MIT', '1.0.0')],
    'GPL-3.0-only': [pkg('dual', 'GPL-3.0-only', '2.0.0')],
  });
  assert.equal(packageCount, 2);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /dual@2\.0\.0/);
});

test('an empty payload FAILS CLOSED — zero audited packages is not a pass', () => {
  // The gate's original sin was passing on an audit that never happened.
  // An empty payload means exactly that now.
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

// --- Coverage: every workspace importer's direct deps must be audited ---

const LOCK = `importers:

  .:
    devDependencies:
      '@biomejs/biome':
        specifier: ^2.2.7
        version: 2.6.11
      vitest:
        specifier: ^3.0.0
        version: 3.2.4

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

settings:
  autoInstallPeers: true
`;

test('extractWorkspaceDependencies parses importers and their direct deps', () => {
  const importers = extractWorkspaceDependencies(LOCK);
  assert.deepEqual([...importers.keys()], ['.', 'packages/core', 'packages/text']);
  assert.deepEqual(importers.get('.'), [
    { name: '@biomejs/biome', version: '2.6.11' },
    { name: 'vitest', version: '3.2.4' },
  ]);
  assert.deepEqual(importers.get('packages/text'), [
    { name: '@leviro/toolkit-core', version: 'link:../core' },
    { name: 'whatwg-mimetype', version: '4.0.0' },
  ]);
});

test('coverage passes when every direct dep was audited; workspace links are skipped', () => {
  const audited = new Set(['@biomejs/biome', 'vitest', 'whatwg-mimetype', 'totally-unrelated']);
  // @leviro/toolkit-core is a link: dependency — not a registry package, so
  // its absence from the audit is correct, not a coverage gap.
  assert.deepEqual(checkCoverage(LOCK, audited), []);
});

test('coverage fails when a workspace dep is missing from the audit', () => {
  const audited = new Set(['@biomejs/biome', 'vitest']); // whatwg-mimetype vanished
  const problems = checkCoverage(LOCK, audited);
  // Both packages/core and packages/text declare it directly.
  assert.equal(problems.length, 2);
  assert.match(problems[0], /packages\/core: dependency whatwg-mimetype missing/);
  assert.match(problems[1], /packages\/text: dependency whatwg-mimetype missing/);
});

test('coverage fails closed on a lockfile with no importers', () => {
  const problems = checkCoverage('settings:\n  autoInstallPeers: true\n', new Set(['x']));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /no importers/);
});

test('the real lockfile and the real audit agree on coverage', async () => {
  // The integration assertion: run the actual gate. If pnpm's licenses output
  // ever stops covering a workspace importer's direct deps, this fails.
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
  const { problems, names } = evaluateLicenses(data);
  assert.deepEqual(problems, []);
  assert.ok(names.size > 100, `expected a real audit, got ${names.size} packages`);
  const lock = readFileSync(new URL('../pnpm-lock.yaml', import.meta.url), 'utf8');
  const coverage = checkCoverage(lock, names);
  assert.deepEqual(coverage, [], `coverage gaps: ${coverage.join('; ')}`);
});
