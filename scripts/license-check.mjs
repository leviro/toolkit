#!/usr/bin/env node
/**
 * License allowlist gate.
 *
 * Fails on any production dependency whose license is not on the allowlist.
 * Run after `pnpm install`. Uses `pnpm licenses list --json`.
 */
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');

const ALLOWED = new Set([
  'MIT',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  '0BSD',
  'Unlicense',
  'CC0-1.0',
  // Audited dual-licence elections (see QUALITY-SECURITY ledger in the plan):
  '(MIT OR GPL-3.0-or-later)', // jszip → MIT elected
  '(MPL-2.0 OR Apache-2.0)', // dompurify → Apache-2.0 elected
  'MPL-2.0',
  // Font assets only:
  'OFL-1.1',
]);

// Hard-prohibited outright, regardless of allowlist gymnastics.
const BANNED = [/^GPL/, /AGPL/, /^LGPL/, /SSPL/, /^CC-BY-NC/];

let out;
try {
  out = execFileSync('pnpm', ['licenses', 'list', '--json'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
} catch (e) {
  console.error('pnpm licenses list failed:', e.message);
  process.exit(1);
}

// pnpm emits the JSON after some preamble; find the first `{`.
const start = out.indexOf('{');
if (start === -1) {
  console.error('No JSON from pnpm licenses list');
  process.exit(1);
}
const data = JSON.parse(out.slice(start));

const problems = [];
const seen = new Map();
for (const [name, info] of Object.entries(data)) {
  const licenses = info?.licenses ?? info?.license ?? [];
  const list = Array.isArray(licenses) ? licenses : [licenses];
  for (const lic of list) {
    const id = typeof lic === 'string' ? lic : (lic?.id ?? String(lic));
    if (!id || id === 'UNKNOWN') {
      problems.push(`${name}: UNKNOWN license`);
      continue;
    }
    if (BANNED.some((re) => re.test(id))) problems.push(`${name}: banned license ${id}`);
    else if (!ALLOWED.has(id)) problems.push(`${name}: ${id} not on allowlist`);
  }
  seen.set(name, list);
}

if (problems.length > 0) {
  console.error('License gate FAILED:');
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`license gate: PASS (${seen.size} production packages audited)`);
