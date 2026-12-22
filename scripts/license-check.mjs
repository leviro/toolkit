#!/usr/bin/env node
/**
 * License allowlist gate.
 *
 * Fails on any dependency whose license is not on the allowlist. Run after
 * `pnpm install`. Uses `pnpm licenses list --json`.
 *
 * The pnpm v10 output shape is keyed BY LICENSE, not by package:
 *
 *     { "MIT": [ { "name": "...", "license": "MIT", "versions": [...] } ], ... }
 *
 * The previous version of this gate iterated those entries as if they were
 * packages, read `.licenses`/`.license` off an array (always undefined), and
 * silently audited zero packages — "PASS (6 production packages audited)" was
 * counting the six license IDs in the output. `evaluateLicenses` is exported
 * so `license-check.test.mjs` can drive it with fixture shapes; the CLI runs
 * only when the file is executed directly.
 */
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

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
  'MIT OR Apache-2.0', // biome → Apache-2.0 elected (dev tooling)
  'MPL-2.0',
  // Permissive, ISC-class:
  'BlueOak-1.0.0', // lru-cache (transitive dev dependency)
  // Font assets only:
  'OFL-1.1',
]);

// Hard-prohibited outright, regardless of allowlist gymnastics.
const BANNED = [/^GPL/, /AGPL/, /^LGPL/, /SSPL/, /^CC-BY-NC/];

/**
 * Evaluate a `pnpm licenses list --json` payload.
 *
 * @param data the parsed JSON: `{ [licenseId]: Array<{ name, license?, versions?, ... }> }`
 * @returns `{ problems, packageCount }` — one problem string per violation.
 */
export function evaluateLicenses(data) {
  const problems = [];
  /** @type {Map<string, string[]>} package key → license ids */
  const seen = new Map();

  for (const [licKey, pkgs] of Object.entries(data ?? {})) {
    if (!Array.isArray(pkgs)) continue;
    for (const pkg of pkgs) {
      if (typeof pkg !== 'object' || pkg === null) continue;
      const name = typeof pkg.name === 'string' ? pkg.name : '(unnamed)';
      const version =
        Array.isArray(pkg.versions) && pkg.versions[0] ? String(pkg.versions[0]) : '?';
      const key = `${name}@${version}`;

      const raw = pkg.license ?? pkg.licenses;
      const list = raw === undefined || raw === null ? [] : Array.isArray(raw) ? raw : [raw];
      const ids = list
        .map((x) => (typeof x === 'string' ? x : x?.id))
        .filter((x) => typeof x === 'string' && x.length > 0);

      const existing = seen.get(key);
      if (existing) {
        for (const id of ids) if (!existing.includes(id)) existing.push(id);
      } else {
        seen.set(key, ids);
      }
      void licKey; // the grouping key is the license; the per-package field is authoritative
    }
  }

  for (const [key, ids] of seen) {
    if (ids.length === 0) {
      problems.push(`${key}: UNKNOWN license (no license field in pnpm output)`);
      continue;
    }
    for (const id of ids) {
      if (id === 'UNKNOWN' || id === 'NONE') {
        problems.push(`${key}: UNKNOWN license`);
      } else if (BANNED.some((re) => re.test(id))) {
        problems.push(`${key}: banned license ${id}`);
      } else if (!ALLOWED.has(id)) {
        problems.push(`${key}: ${id} not on allowlist`);
      }
    }
  }

  return { problems, packageCount: seen.size };
}

function main() {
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
  const { problems, packageCount } = evaluateLicenses(data);

  if (problems.length > 0) {
    console.error('License gate FAILED:');
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(`license gate: PASS (${packageCount} packages audited)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
