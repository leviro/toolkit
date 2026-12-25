#!/usr/bin/env node
/**
 * Decides whether this commit publishes, and publishes it.
 *
 * A release is a version in `packages/<name>/package.json` that npm does not have.
 * The versions are set in the pull request. The Release workflow, started by
 * hand, publishes them.
 *
 *   node scripts/publish-gate.mjs --plan   print the plan, write the job output
 *   node scripts/publish-gate.mjs          publish
 *
 * Nothing reaches npm unless all of these hold:
 * 1. `RELEASE_VERIFIED_SHA` equals `GITHUB_SHA`: every check passed for this
 *    exact commit.
 * 2. No changeset is waiting. A waiting one means the versions are not final.
 * 3. No version is lower than the newest one on npm.
 * A registry answer other than "found" or "not found" stops the run.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(import.meta.dirname, '..');
const REGISTRY = 'https://registry.npmjs.org';

export function readPackages(root = ROOT) {
  const dir = join(root, 'packages');
  return readdirSync(dir)
    .sort()
    .map((name) => join(dir, name, 'package.json'))
    .filter((file) => existsSync(file))
    .map((file) => JSON.parse(readFileSync(file, 'utf8')))
    .filter((pkg) => pkg.private !== true)
    .map(({ name, version }) => ({ name, version }));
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
  for (const { name, version } of packages) {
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
    release.push({ name, version });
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
        headers: { accept: 'application/vnd.npm.install-v1+json' },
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
  const result = spawnSync('pnpm', ['exec', 'changeset', 'publish', '--no-git-tag'], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  return result.status ?? 1;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) process.exitCode = await main();
