/**
 * Negative tests for the license gate — the gate that previously audited
 * nothing (it read `.licenses` off pnpm's license-keyed arrays, got undefined
 * for every package, and passed). Each fixture is a slice of real
 * `pnpm licenses list --json` shape: `{ [licenseId]: [ { name, license, versions } ] }`.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateLicenses } from './license-check.mjs';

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

test('an empty payload passes with zero packages', () => {
  const { problems, packageCount } = evaluateLicenses({});
  assert.deepEqual(problems, []);
  assert.equal(packageCount, 0);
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
