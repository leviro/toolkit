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
 * `evaluateLicenses` is exported so `license-check.test.mjs` can drive it with
 * fixture shapes; the CLI runs only when the file is executed directly.
 *
 * Coverage verifies BOTH:
 *   1. Direct dependencies of every workspace importer (`importers:` in
 *      `pnpm-lock.yaml`), skipping `link:`/`workspace:` internal links.
 *   2. The full resolved transitive dependency graph (`packages:` and
 *      `snapshots:` in `pnpm-lock.yaml`), skipping ONLY optional
 *      platform-specific packages whose `os`/`cpu`/`libc` constraints do not
 *      match the current host (which pnpm does not install or emit in
 *      `pnpm licenses list --json`).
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
  // Audited dual-licence elections (docs/LICENSE-POLICY.md §1):
  '(MIT OR GPL-3.0-or-later)', // jszip -> MIT elected
  '(MPL-2.0 OR Apache-2.0)', // dompurify -> Apache-2.0 elected
  'MIT OR Apache-2.0', // biome -> Apache-2.0 elected (dev tooling)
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
  // never bundled into any published artifact.
  '(BSD-2-Clause AND MIT)', // @mixmark-io/domino -> turndown (dev/test)
  // PSF-2.0: BSD-3-class permissive. Admitted 2026-12-23 for argparse
  // (transitive of js-yaml, unavoidable). Compliance obligations
  // (docs/LICENSE-POLICY.md §3.2): full license text + PSF copyright notice
  // reproduced in THIRD_PARTY_NOTICES.md, no PSF marks used in endorsement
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

/** Strip pnpm peer suffixes: `1.0.0(foo@2.0.0)` -> `1.0.0`. */
function baseVersion(value) {
  const idx = value.indexOf('(');
  return (idx === -1 ? value : value.slice(0, idx)).trim();
}

/** Parse a lockfile `packages:` or `snapshots:` key into `{ name, version }`. */
function parsePackageKey(rawKey) {
  let key = rawKey.trim().replace(/:$/, '');
  if ((key.startsWith("'") && key.endsWith("'")) || (key.startsWith('"') && key.endsWith('"'))) {
    key = key.slice(1, -1);
  }
  const stripped = baseVersion(key);
  const at = stripped.lastIndexOf('@');
  if (at <= 0) return null;
  return { name: stripped.slice(0, at), version: stripped.slice(at + 1) };
}

function unquote(value) {
  return value.trim().replace(/^['"]|['"]$/g, '');
}

function detectHostLibc(platform) {
  if (platform !== 'linux') return null;
  try {
    const header = process.report?.getReport?.()?.header;
    return header?.glibcVersionRuntime ? 'glibc' : 'musl';
  } catch {
    return 'glibc';
  }
}

function matchesConstraint(list, hostValue) {
  if (!list || list.length === 0) return true;
  if (hostValue == null) return false;
  const negated = list.filter((item) => item.startsWith('!')).map((item) => item.slice(1));
  const positive = list.filter((item) => !item.startsWith('!'));
  if (negated.includes(hostValue)) return false;
  if (positive.length > 0) return positive.includes(hostValue);
  return true;
}

/**
 * Return true iff a resolved lockfile package is an optional platform-specific
 * package whose `os`/`cpu`/`libc` constraints do NOT match the current host.
 *
 * Non-optional packages (even with platform tags) and optional packages without
 * platform constraints (e.g. `@colors/colors`, `@napi-rs/canvas`) return false
 * so they remain mandatory in the license audit.
 */
export function isNonMatchingOptionalPlatformPackage(pkgMeta, snapshotMeta, host) {
  if (snapshotMeta?.optionalOnly !== true) return false;
  const hasPlatformTag =
    (pkgMeta.os && pkgMeta.os.length > 0) ||
    (pkgMeta.cpu && pkgMeta.cpu.length > 0) ||
    (pkgMeta.libc && pkgMeta.libc.length > 0);
  if (!hasPlatformTag) return false;

  const platform = host?.platform ?? process.platform;
  const arch = host?.arch ?? process.arch;
  const libc = host?.libc !== undefined ? host.libc : detectHostLibc(platform);

  if (!matchesConstraint(pkgMeta.os, platform)) return true;
  if (!matchesConstraint(pkgMeta.cpu, arch)) return true;
  if (pkgMeta.libc && pkgMeta.libc.length > 0) {
    if (platform !== 'linux') return true;
    if (!matchesConstraint(pkgMeta.libc, libc)) return true;
  }
  return false;
}

/**
 * Evaluate a `pnpm licenses list --json` payload.
 *
 * FAILS CLOSED: an empty, missing, or malformed payload is a problem, not a
 * pass. Records EVERY version in `pkg.versions` so multi-version packages
 * cannot hide an unapproved version behind `versions[0]`.
 *
 * @param data the parsed JSON: `{ [licenseId]: Array<{ name, license?, versions?, ... }> }`
 * @returns `{ problems, packageCount, names, keys }`
 */
export function evaluateLicenses(data) {
  const problems = [];
  /** @type {Map<string, string[]>} package@version -> license ids */
  const seen = new Map();

  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    problems.push(
      `malformed audit payload: expected an object keyed by license, got ${
        data === null ? 'null' : Array.isArray(data) ? 'an array' : typeof data
      }`,
    );
    return { problems, packageCount: 0, names: new Set(), keys: new Set() };
  }

  for (const [licKey, pkgs] of Object.entries(data)) {
    if (!Array.isArray(pkgs)) continue;
    for (const pkg of pkgs) {
      if (typeof pkg !== 'object' || pkg === null) continue;
      const name = typeof pkg.name === 'string' ? pkg.name : '(unnamed)';
      const versions =
        Array.isArray(pkg.versions) && pkg.versions.length > 0
          ? pkg.versions.map((v) => String(v))
          : ['?'];

      const raw = pkg.license ?? pkg.licenses;
      const list = raw === undefined || raw === null ? [] : Array.isArray(raw) ? raw : [raw];
      const ids = list
        .map((x) => (typeof x === 'string' ? x : x?.id))
        .filter((x) => typeof x === 'string' && x.length > 0);

      for (const version of versions) {
        const key = `${name}@${version}`;
        const existing = seen.get(key);
        if (existing) {
          for (const id of ids) if (!existing.includes(id)) existing.push(id);
        } else {
          seen.set(key, [...ids]);
        }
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

  const keys = new Set(seen.keys());
  const names = new Set();
  for (const key of keys) names.add(key.slice(0, key.lastIndexOf('@')));
  return { problems, packageCount: seen.size, names, keys };
}

/**
 * Extract each workspace importer's DIRECT dependencies from pnpm-lock.yaml.
 *
 * Workspace-internal (`workspace:` / `link:`) dependencies are reported with
 * their raw version so the coverage check can skip them: they are not registry
 * packages and never appear in the licenses output.
 *
 * @returns Map of importer path (e.g. `.`, `packages/core`) ->
 *   `Array<{ name, version, kind? }>`.
 */
export function extractWorkspaceDependencies(lockText) {
  /** @type {Map<string, Array<{ name: string, version: string, kind: string }>>} */
  const importers = new Map();
  let inImporters = false;
  let current = null;
  let depKind = null;
  let pendingName = null;

  for (const line of lockText.split('\n')) {
    if (/^importers:/.test(line)) {
      inImporters = true;
      continue;
    }
    if (inImporters && /^\S/.test(line)) {
      inImporters = false;
      current = null;
      depKind = null;
      pendingName = null;
      continue;
    }
    if (!inImporters) continue;

    const importer = /^ {2}(\S.*):$/.exec(line);
    if (importer) {
      current = unquote(importer[1]);
      importers.set(current, []);
      depKind = null;
      pendingName = null;
      continue;
    }
    if (!current) continue;
    const kindMatch = /^ {4}(dependencies|devDependencies|optionalDependencies):$/.exec(line);
    if (kindMatch) {
      depKind = kindMatch[1];
      continue;
    }
    if (/^ {4}\S/.test(line)) {
      depKind = null;
      pendingName = null;
      continue;
    }
    if (!depKind) continue;

    const dep = /^ {6}(\S.*):$/.exec(line);
    if (dep) {
      pendingName = unquote(dep[1]);
      importers.get(current).push({ name: pendingName, version: '', kind: depKind });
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
 * Parse `importers:`, `packages:`, and `snapshots:` from `pnpm-lock.yaml`
 * into the resolved dependency graph so transitive coverage can be verified.
 */
export function extractLockfileGraph(lockText) {
  const importers = extractWorkspaceDependencies(lockText);
  /** @type {Map<string, { key: string, name: string, version: string, os?: string[], cpu?: string[], libc?: string[] }>} */
  const packages = new Map();
  /** @type {Map<string, { key: string, name: string, version: string, optionalOnly: boolean, deps: Array<{ name: string, version: string, optional: boolean }> }>} */
  const snapshots = new Map();

  let section = null;
  let currentPkgKey = null;
  let currentSnapKey = null;
  let currentSnapOptional = false;
  let snapDepKind = null;

  const finalizeSnapEntry = () => {
    if (!currentSnapKey) return;
    const entry = snapshots.get(currentSnapKey);
    if (entry && !currentSnapOptional) {
      entry.optionalOnly = false;
    }
    currentSnapKey = null;
    currentSnapOptional = false;
    snapDepKind = null;
  };

  for (const line of lockText.split('\n')) {
    if (/^packages:/.test(line)) {
      finalizeSnapEntry();
      section = 'packages';
      currentPkgKey = null;
      continue;
    }
    if (/^snapshots:/.test(line)) {
      finalizeSnapEntry();
      section = 'snapshots';
      currentPkgKey = null;
      continue;
    }
    if (/^\S/.test(line)) {
      finalizeSnapEntry();
      section = null;
      currentPkgKey = null;
      continue;
    }

    if (section === 'packages') {
      const header = /^ {2}(\S.*):$/.exec(line);
      if (header) {
        const parsed = parsePackageKey(header[1]);
        if (parsed) {
          currentPkgKey = `${parsed.name}@${parsed.version}`;
          if (!packages.has(currentPkgKey)) {
            packages.set(currentPkgKey, {
              key: currentPkgKey,
              name: parsed.name,
              version: parsed.version,
            });
          }
        } else {
          currentPkgKey = null;
        }
        continue;
      }
      if (!currentPkgKey) continue;
      const platformMatch = /^ {4}(os|cpu|libc): \[(.+)\]$/.exec(line);
      if (platformMatch) {
        packages.get(currentPkgKey)[platformMatch[1]] = platformMatch[2]
          .split(',')
          .map((s) => unquote(s))
          .filter(Boolean);
      }
    } else if (section === 'snapshots') {
      const header = /^ {2}(\S.*):(?:\s*\{\})?$/.exec(line);
      if (header) {
        finalizeSnapEntry();
        const parsed = parsePackageKey(header[1]);
        if (parsed) {
          currentSnapKey = `${parsed.name}@${parsed.version}`;
          if (!snapshots.has(currentSnapKey)) {
            snapshots.set(currentSnapKey, {
              key: currentSnapKey,
              name: parsed.name,
              version: parsed.version,
              optionalOnly: true,
              deps: [],
            });
          }
          currentSnapOptional = false;
          snapDepKind = null;
        }
        continue;
      }
      if (!currentSnapKey) continue;
      if (/^ {4}optional: true$/.test(line)) {
        currentSnapOptional = true;
        continue;
      }
      const kindMatch = /^ {4}(dependencies|optionalDependencies):$/.exec(line);
      if (kindMatch) {
        snapDepKind = kindMatch[1];
        continue;
      }
      if (/^ {4}\S/.test(line)) {
        snapDepKind = null;
        continue;
      }
      if (snapDepKind) {
        const dep = /^ {6}(\S.*?): (.+)$/.exec(line);
        if (dep) {
          const depName = unquote(dep[1]);
          const depVersion = baseVersion(unquote(dep[2]));
          snapshots.get(currentSnapKey).deps.push({
            name: depName,
            version: depVersion,
            optional: snapDepKind === 'optionalDependencies',
          });
        }
      }
    }
  }
  finalizeSnapEntry();

  return { importers, packages, snapshots };
}

/**
 * Verify every workspace importer's direct dependencies AND the full resolved
 * transitive lockfile graph appear in the license audit.
 *
 * Accepts either a `Set<string>` (package names or `name@version` keys) or
 * `{ names: Set<string>, keys?: Set<string> }` from `evaluateLicenses`.
 *
 * Legitimate exceptions (fail-closed):
 *   - `link:` / `workspace:` dependencies (internal workspace packages, not
 *     registry packages).
 *   - `optional: true` packages in `snapshots:` carrying `os`/`cpu`/`libc`
 *     constraints in `packages:` that do not match the current host platform.
 */
export function checkCoverage(lockText, audited, host) {
  const problems = [];
  const { importers, packages, snapshots } = extractLockfileGraph(lockText);
  if (importers.size === 0) {
    problems.push('pnpm-lock.yaml has no importers — cannot verify coverage (fail-closed)');
    return problems;
  }

  let auditedNames;
  let auditedKeys = null;
  if (audited instanceof Set) {
    auditedNames = audited;
  } else {
    auditedNames = audited?.names ?? new Set();
    auditedKeys = audited?.keys ?? null;
  }

  const isAudited = (name, version) => {
    if (auditedKeys && version) return auditedKeys.has(`${name}@${version}`);
    return auditedNames.has(name);
  };

  let registryDirectCount = 0;
  const directKeys = new Set();

  for (const [importer, deps] of importers) {
    for (const { name, version, kind } of deps) {
      if (version.startsWith('link:') || version.startsWith('workspace:')) continue;
      registryDirectCount++;
      const cleanVersion = baseVersion(version);
      const key = `${name}@${cleanVersion}`;
      directKeys.add(key);

      const pkgMeta = packages.get(key);
      const snapMeta = snapshots.get(key);
      if (
        kind === 'optionalDependencies' &&
        pkgMeta &&
        isNonMatchingOptionalPlatformPackage(pkgMeta, snapMeta, host)
      ) {
        continue;
      }
      if (!isAudited(name, cleanVersion)) {
        problems.push(
          `${importer}: ${kind === 'devDependencies' ? 'dev ' : ''}dependency ${
            auditedKeys && cleanVersion ? key : name
          } missing from the license audit`,
        );
      }
    }
  }

  if (registryDirectCount > 0 && packages.size === 0) {
    problems.push(
      'pnpm-lock.yaml has no packages section — cannot verify transitive coverage (fail-closed)',
    );
    return problems;
  }

  // Verify every resolved package in `packages:` (the full transitive closure)
  // is audited unless it is an uninstalled non-matching optional platform pkg.
  for (const [key, pkgMeta] of packages) {
    if (directKeys.has(key)) continue; // already reported at importer level if missing
    const snapMeta = snapshots.get(key);
    if (isNonMatchingOptionalPlatformPackage(pkgMeta, snapMeta, host)) continue;
    if (!isAudited(pkgMeta.name, pkgMeta.version)) {
      problems.push(
        `transitive package ${auditedKeys ? key : pkgMeta.name} missing from the license audit`,
      );
    }
  }

  // Fail-closed check: any edge in `snapshots:` pointing to a package missing
  // from `packages:` itself signals a broken/truncated lockfile.
  for (const [snapKey, snap] of snapshots) {
    for (const edge of snap.deps) {
      const edgeKey = `${edge.name}@${edge.version}`;
      if (!packages.has(edgeKey)) {
        problems.push(
          `lockfile integrity gap: ${snapKey} depends on ${edgeKey} missing from packages`,
        );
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
  const { problems, packageCount, names, keys } = evaluateLicenses(data);

  // Coverage: every workspace importer's direct dependencies AND the resolved
  // transitive lockfile graph must have been audited.
  let lockText;
  try {
    lockText = readFileSync(join(ROOT, 'pnpm-lock.yaml'), 'utf8');
  } catch {
    problems.push('pnpm-lock.yaml unreadable — cannot verify coverage (fail-closed)');
  }
  if (lockText !== undefined) {
    problems.push(...checkCoverage(lockText, { names, keys }));
  }

  if (problems.length > 0) {
    console.error('License gate FAILED:');
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(
    `license gate: PASS (${packageCount} packages audited, ` +
      `direct + transitive coverage verified for ${lockText === undefined ? 0 : extractWorkspaceDependencies(lockText).size} workspace importers)`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
