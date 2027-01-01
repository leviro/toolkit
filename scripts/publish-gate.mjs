#!/usr/bin/env node
/**
 * Decides whether this commit has a release, and publishes it on npm.
 *
 * A release is a version in `packages/<name>/package.json` that npm does not have.
 * The versions are set in the pull request. The Release workflow, started by
 * hand, publishes packed tarballs directly using the npm trusted publisher.
 *
 *   node scripts/publish-gate.mjs --plan   print the plan, write the job output
 *   node scripts/publish-gate.mjs          publish the packages
 *
 * Nothing reaches npm unless all of these hold:
 * 1. `RELEASE_VERIFIED_SHA` equals `GITHUB_SHA`: every check passed for this
 *    exact commit.
 * 2. No changeset is waiting. A waiting one means the versions are not final.
 * 3. No version is lower than the newest one on npm.
 * A registry answer other than "found" or "not found" stops the run.
 */
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(import.meta.dirname, '..');
const REGISTRY = 'https://registry.npmjs.org';

export function readPackages(root = ROOT) {
  const dir = join(root, 'packages');
  return readdirSync(dir)
    .sort()
    .map((name) => join(dir, name, 'package.json'))
    .filter((file) => existsSync(file))
    .map((file) => ({ dir: dirname(file), pkg: JSON.parse(readFileSync(file, 'utf8')) }))
    .filter(({ pkg }) => pkg.private !== true)
    .map(({ dir, pkg }) => ({
      name: pkg.name,
      version: pkg.version,
      dir,
      dependencies: [
        ...new Set([
          ...Object.keys(pkg.dependencies ?? {}),
          ...Object.keys(pkg.optionalDependencies ?? {}),
          ...Object.keys(pkg.peerDependencies ?? {}),
        ]),
      ],
    }));
}

export function readPendingChangesets(root = ROOT) {
  return readdirSync(join(root, '.changeset')).filter(
    (file) => file.endsWith('.md') && file !== 'README.md',
  );
}

function parseVersion(value) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(value ?? ''));
  return match ? match.slice(1).map(Number) : null;
}

function isLower(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}

/** `published` maps a package name to `{ versions, latest }`, or null when npm has no such package. */
export function planRelease(packages, published) {
  const release = [];
  const problems = [];
  for (const pkg of packages) {
    const { name, version } = pkg;
    const current = parseVersion(version);
    if (!current) {
      problems.push(`${name} has the version "${version}", expected x.y.z`);
      continue;
    }
    if (!published.has(name)) {
      problems.push(`${name} was not looked up on npm`);
      continue;
    }
    const known = published.get(name);
    if (known?.versions.includes(version)) continue;
    const latest = parseVersion(known?.latest);
    if (latest && isLower(current, latest)) {
      problems.push(`${name}@${version} is lower than ${known.latest} on npm`);
      continue;
    }
    release.push(pkg);
  }
  return { release, problems };
}

export function evaluatePublishGate({ release, problems, pendingChangesets }) {
  if (problems.length > 0) return { action: 'refuse', reason: problems.join('; ') };
  if (release.length === 0) return { action: 'skip', reason: 'npm already has every version' };
  if (pendingChangesets.length > 0)
    return {
      action: 'refuse',
      reason: `run "pnpm version-packages" first, waiting: ${pendingChangesets.join(', ')}`,
    };
  return { action: 'publish', reason: release.map((p) => `${p.name}@${p.version}`).join(', ') };
}

export function isVerified(env) {
  const verified = env.RELEASE_VERIFIED_SHA?.trim();
  return Boolean(verified) && verified === env.GITHUB_SHA?.trim();
}

export async function lookUp(packages, fetchImpl = fetch) {
  const published = new Map();
  await Promise.all(
    packages.map(async ({ name }) => {
      const response = await fetchImpl(`${REGISTRY}/${encodeURIComponent(name)}`, {
        headers: { accept: 'application/vnd.npm.install-v1+json', 'cache-control': 'no-cache' },
        signal: AbortSignal.timeout(30_000),
      });
      if (response.status === 404) return published.set(name, null);
      if (!response.ok) throw new Error(`npm answered ${response.status} for ${name}`);
      const body = await response.json();
      return published.set(name, {
        versions: Object.keys(body.versions ?? {}),
        latest: body['dist-tags']?.latest,
      });
    }),
  );
  return published;
}

/** Order pending packages so their internal dependencies are public first. */
export function orderRelease(release) {
  const pending = new Map(release.map((pkg) => [pkg.name, pkg]));
  const ordered = [];
  while (pending.size > 0) {
    const ready = [...pending.values()].filter(
      (pkg) => !(pkg.dependencies ?? []).some((name) => name !== pkg.name && pending.has(name)),
    );
    if (ready.length === 0) throw new Error('release: workspace dependency cycle');
    for (const pkg of ready) {
      pending.delete(pkg.name);
      ordered.push(pkg);
    }
  }
  return ordered;
}

/** A failed publish must never be reported as a successful release. */
export function readPublishResult({ status, stdout, stderr, error: spawnError }) {
  if (status === 0) return { state: 'published' };
  let error;
  try {
    error = JSON.parse(stdout.slice(stdout.indexOf('{'))).error;
  } catch {}
  const summary = error?.summary ?? '';
  return {
    state: 'failed',
    message: `${error?.code ?? ''} ${summary}`.trim() || stderr || stdout || String(spawnError),
  };
}

/** pnpm packs so workspace ranges are rewritten; npm publishes the exact tarball via OIDC. */
export function publishPackage(
  { dir },
  outDir,
  run = (command, args) => spawnSync(command, args, { cwd: dir, encoding: 'utf8' }),
) {
  const packed = run('pnpm', ['pack', '--json', '--pack-destination', outDir]);
  if (packed.status !== 0)
    return { state: 'failed', message: packed.stderr || packed.stdout || String(packed.error) };
  const { filename } = JSON.parse(packed.stdout.slice(packed.stdout.indexOf('{')));
  const tarball = resolve(outDir, filename);
  return readPublishResult(
    run('npm', ['publish', tarball, '--json', '--access', 'public', '--tag', 'latest']),
  );
}

export function publishAll(release, publish = publishPackage) {
  // Refuse a cycle before publishing anything.
  const ordered = orderRelease(release);
  const outDir = mkdtempSync(join(tmpdir(), 'toolkit-publish-'));
  try {
    for (const pkg of ordered) {
      const { state, message } = publish(pkg, outDir);
      const id = `${pkg.name}@${pkg.version}`;
      if (state !== 'published') {
        console.error(`publish: ${id} failed\n${message}`);
        return 1;
      }
      console.log(`publish: ${id} is published`);
    }
    return 0;
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}

async function main() {
  const packages = readPackages();
  const plan = planRelease(packages, await lookUp(packages));
  const decision = evaluatePublishGate({
    ...plan,
    pendingChangesets: readPendingChangesets(),
  });
  console.log(`publish: ${decision.action} (${decision.reason})`);
  if (decision.action === 'refuse') return 1;

  if (process.argv.includes('--plan')) {
    const { GITHUB_OUTPUT } = process.env;
    if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, `publish=${decision.action === 'publish'}\n`);
    return 0;
  }
  if (decision.action === 'skip') return 0;
  if (!isVerified(process.env)) {
    console.error('publish: refuse (the checks did not pass for this exact commit)');
    return 1;
  }
  return publishAll(plan.release);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) process.exitCode = await main();
