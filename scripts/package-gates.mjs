#!/usr/bin/env node
/**
 * Per-package quality gates, applied automatically to EVERY publishable
 * workspace package.
 *
 * Previously the CI packaging job hard-coded `@leviro/toolkit-core`'s
 * size/publint/attw checks; a new package shipped without them unless someone
 * remembered to edit the workflow. This script discovers every
 * `packages/*` directory whose package.json is not `"private": true` and
 * requires each to carry and pass:
 *
 *   - `size`      — size-limit budget (gzip) on the built entry
 *   - `lint:pack` — publint --strict + are-the-types-wrong on the packed tarball
 *
 * A publishable package missing either script fails the gate by name, so the
 * omission is loud instead of silent.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const PACKAGES_DIR = join(ROOT, 'packages');

const REQUIRED_SCRIPTS = ['size', 'lint:pack'];

function discoverPublishable() {
  const out = [];
  for (const entry of readdirSync(PACKAGES_DIR)) {
    const dir = join(PACKAGES_DIR, entry);
    if (!statSync(dir).isDirectory()) continue;
    const pkgPath = join(dir, 'package.json');
    let pkg;
    try {
      pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    } catch {
      continue; // not a package directory
    }
    if (pkg.private === true) continue;
    out.push({ name: pkg.name, dir, scripts: pkg.scripts ?? {} });
  }
  return out;
}

function run(cmd, args, cwd) {
  execFileSync(cmd, args, { cwd, stdio: 'inherit' });
}

const packages = discoverPublishable();
if (packages.length === 0) {
  console.error('package gates: no publishable packages found under packages/');
  process.exit(1);
}

let failed = false;
for (const { name, scripts } of packages) {
  for (const script of REQUIRED_SCRIPTS) {
    if (!scripts[script]) {
      console.error(`package gates: ${name} is missing the "${script}" script`);
      failed = true;
    }
  }
  if (failed && !REQUIRED_SCRIPTS.every((s) => scripts[s])) continue;

  console.log(`\n=== package gates: ${name} ===`);
  try {
    run('pnpm', ['--filter', name, 'size'], ROOT);
    run('pnpm', ['--filter', name, 'lint:pack'], ROOT);
  } catch {
    console.error(`package gates: ${name} FAILED`);
    failed = true;
  }
}

if (failed) process.exit(1);
console.log(
  `\npackage gates: PASS (${packages.length} publishable packages: ${packages.map((p) => p.name).join(', ')})`,
);
