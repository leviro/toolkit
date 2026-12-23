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
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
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
  // pako 1.0.11 declares "(MIT AND Zlib)" and BOTH license texts are
  // reproduced in the shipped notices (packages/pdf/THIRD_PARTY_NOTICES.md:
  // MIT grant + the full Zlib license with its three restrictions), so the
  // AND obligations travel with the bundle. Admitted with that evidence,
  // verified 2026-12-23 from the installed package.
  '(MIT AND Zlib)',
  // Permissive, ISC-class:
  'BlueOak-1.0.0', // lru-cache (transitive dev dependency)
  // Compound AND of two already-allowlisted permissive licenses. Verified
  // 2026-12-23 from the installed @mixmark-io/domino@2.3.0 LICENSE file: it
  // ships the full BSD-2-Clause (Mozilla) AND MIT (Google) texts, so the AND
  // obligations travel with the package itself. Dev-only transitive
  // dependency of the optional `turndown` peer (its Node DOM fallback);
  // never bundled into any published Leviro artifact.
  '(BSD-2-Clause AND MIT)', // @mixmark-io/domino → turndown (dev/test)
  // PSF-2.0: BSD-3-class permissive. Admitted 2026-12-23 for argparse
  // (transitive of js-yaml, unavoidable). Compliance obligations
  // (docs/LICENSE-POLICY.md §3.2): full license text + PSF copyright notice
  // reproduced in THIRD_PARTY_NOTICES.md, no PSF marks used in Leviro
  // materials, package bundled unmodified. 'Python-2.0' is the legacy SPDX
  // alias some argparse versions declare in package.json (same license).
  'PSF-2.0',
  'Python-2.0',
  // Font assets only:
  'OFL-1.1',
]);

// Hard-prohibited outright, regardless of allowlist gymnastics.
const BANNED = [
  /^GPL/,
  /AGPL/,
  /^LGPL/,
  /SSPL/,
  /^CC-BY-NC/,
  /^BUSL/, // Business Source License — time-delayed OSS, not OSS for us
  /^BSL/, // BSL-1.1 (Netflix et al.) — same treatment
  /Business Source License/i,
  /^UNLICENSED/,
];

/**
 * Evaluate a `pnpm licenses list --json` payload.
 *
 * FAILS CLOSED: an empty, missing, or malformed payload is a problem, not a
 * pass. The gate's whole job is auditing dependencies; a payload that yields
 * zero packages means the audit never happened (pnpm changed its output shape,
 * the command errored into stdout, a filter ate everything) and a
 * "PASS (0 packages audited)" is exactly the silent no-op this gate exists to
 * prevent.
 *
 * @param data the parsed JSON: `{ [licenseId]: Array<{ name, license?, versions?, ... }> }`
 * @returns `{ problems, packageCount, names }` — one problem string per
 *   violation; `names` is the set of audited package names for the coverage
 *   check in `checkCoverage`.
 */
export function evaluateLicenses(data) {
  const problems = [];
  /** @type {Map<string, string[]>} package key → license ids */
  const seen = new Map();

  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    problems.push(
      `malformed audit payload: expected an object keyed by license, got ${
        data === null ? 'null' : Array.isArray(data) ? 'an array' : typeof data
      }`,
    );
    return { problems, packageCount: 0, names: new Set() };
  }

  for (const [licKey, pkgs] of Object.entries(data)) {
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

  if (seen.size === 0) {
    problems.push('audit produced zero packages — fail-closed (empty or unparseable pnpm output)');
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

  const names = new Set();
  for (const key of seen.keys()) names.add(key.slice(0, key.lastIndexOf('@')));
  return { problems, packageCount: seen.size, names };
}

/**
 * Extract each workspace importer's DIRECT dependencies from pnpm-lock.yaml.
 *
 * `pnpm licenses list --json` covers the whole dependency graph, but "the gate
 * ran" is not "the gate covered this package": if a workspace package's
 * dependencies silently vanished from the audit (a broken importer entry, a
 * filter, a pnpm behaviour change), the license check would pass while that
 * package went unexamined. The lockfile is the authority on what each importer
 * declares, so every direct dependency name must appear in the audited set.
 *
 * Workspace-internal (`workspace:` / `link:`) dependencies are reported with
 * their version so the coverage check can skip them: they are not registry
 * packages and never appear in the licenses output.
 *
 * @returns Map of importer path (e.g. `.`, `packages/core`) →
 *   `Array<{ name, version }>`.
 */
export function extractWorkspaceDependencies(lockText) {
  /** @type {Map<string, Array<{ name: string, version: string }>>} */
  const importers = new Map();
  let inImporters = false;
  let current = null;
  let inDeps = false;
  /** Name of the dep whose version line we're waiting for. */
  let pendingName = null;

  for (const line of lockText.split('\n')) {
    if (/^importers:/.test(line)) {
      inImporters = true;
      continue;
    }
    if (inImporters && /^\S/.test(line)) {
      // Next top-level section: importers are done.
      inImporters = false;
      current = null;
      inDeps = false;
      pendingName = null;
      continue;
    }
    if (!inImporters) continue;

    const importer = /^ {2}(\S.*):$/.exec(line);
    if (importer) {
      current = importer[1].replace(/^['"]|['"]$/g, '');
      importers.set(current, []);
      inDeps = false;
      pendingName = null;
      continue;
    }
    if (!current) continue;
    if (/^ {4}(dependencies|devDependencies|optionalDependencies):$/.test(line)) {
      inDeps = true;
      continue;
    }
    if (/^ {4}\S/.test(line)) {
      inDeps = false;
      pendingName = null;
      continue;
    } // any other 4-space key ends the section
    if (!inDeps) continue;

    const dep = /^ {6}(\S.*):$/.exec(line);
    if (dep) {
      pendingName = dep[1].replace(/^['"]|['"]$/g, '');
      importers.get(current).push({ name: pendingName, version: '' });
      continue;
    }
    const version = /^ {8}version: (.+)$/.exec(line);
    if (version && pendingName !== null) {
      importers.get(current).at(-1).version = version[1].trim();
      pendingName = null;
    }
  }
  return importers;
}

/**
 * Verify every workspace importer's direct dependencies appear in the audit.
 * Name-level, not version-level: the licenses output keys packages by
 * `name@versions[0]`, and a dependency resolved to a different version than
 * the lockfile's first entry would false-positive on an exact match.
 * Workspace-internal links are skipped — they are not registry packages.
 */
export function checkCoverage(lockText, auditedNames) {
  const problems = [];
  const importers = extractWorkspaceDependencies(lockText);
  if (importers.size === 0) {
    problems.push('pnpm-lock.yaml has no importers — cannot verify coverage (fail-closed)');
    return problems;
  }
  for (const [importer, deps] of importers) {
    for (const { name, version } of deps) {
      if (version.startsWith('link:') || version.startsWith('workspace:')) continue;
      if (!auditedNames.has(name)) {
        problems.push(`${importer}: dependency ${name} missing from the license audit`);
      }
    }
  }
  return problems;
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
  const { problems, packageCount, names } = evaluateLicenses(data);

  // Coverage: every workspace importer's direct dependencies must have been
  // audited. The lockfile is read fail-closed too — an unreadable lockfile
  // means coverage cannot be proven.
  let lockText;
  try {
    lockText = readFileSync(join(ROOT, 'pnpm-lock.yaml'), 'utf8');
  } catch {
    problems.push('pnpm-lock.yaml unreadable — cannot verify coverage (fail-closed)');
  }
  if (lockText !== undefined) {
    problems.push(...checkCoverage(lockText, names));
  }

  if (problems.length > 0) {
    console.error('License gate FAILED:');
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(
    `license gate: PASS (${packageCount} packages audited, ` +
      `coverage verified for ${lockText === undefined ? 0 : extractWorkspaceDependencies(lockText).size} workspace importers)`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
