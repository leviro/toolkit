#!/usr/bin/env node
/**
 * Deterministic workspace test-integrity and coverage report.
 *
 * Runs each publishable package's Vitest suite with the JSON reporter, prints
 * per-package passed/failed/skipped totals, lists optional-engine skips with
 * their test names, and fails closed on unexpected failures or skipped
 * real-engine tests when REQUIRE_REAL_FFMPEG=1 / REQUIRE_REAL_SHARP=1.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(import.meta.dirname, '..');

export function isFfmpegEngineTest(file) {
  const name = basename(String(file ?? ''));
  return name === 'real-ffmpeg.spec.ts' || name === 'node-ffmpeg.spec.ts';
}

export function isSharpEngineTest(file) {
  return basename(String(file ?? '')) === 'node-sharp.spec.ts';
}

export function parseVitestJson(json, pkgName) {
  const tests = [];
  for (const fileResult of json.testResults ?? []) {
    const file = fileResult.name ?? '';
    for (const assertion of fileResult.assertionResults ?? []) {
      const status =
        assertion.status === 'passed'
          ? 'passed'
          : assertion.status === 'failed'
            ? 'failed'
            : 'skipped';
      const title = assertion.title ?? assertion.fullName ?? '(unnamed)';
      const ancestors = Array.isArray(assertion.ancestorTitles)
        ? assertion.ancestorTitles.filter((part) => typeof part === 'string')
        : [];
      tests.push({
        package: pkgName,
        file,
        title,
        fullName:
          assertion.fullName ?? [...ancestors, title].filter((part) => part.length > 0).join(' '),
        status,
      });
    }
  }
  const count = (status) => tests.filter((t) => t.status === status).length;
  return {
    package: pkgName,
    total: tests.length,
    passed: count('passed'),
    failed: count('failed'),
    skipped: count('skipped'),
    tests,
  };
}

export function evaluateSkipPolicy(summaries, env = process.env) {
  const problems = [];
  const requireFfmpeg = env.REQUIRE_REAL_FFMPEG === '1' || env.REQUIRE_REAL_ENGINES === '1';
  const requireSharp = env.REQUIRE_REAL_SHARP === '1';
  for (const summary of summaries) {
    for (const test of summary.tests) {
      if (test.status !== 'skipped') continue;
      if (requireFfmpeg && isFfmpegEngineTest(test.file)) {
        problems.push(
          `REQUIRE_REAL_FFMPEG=1 but skipped real-FFmpeg test: ${summary.package} :: ${test.title}`,
        );
      }
      if (
        requireSharp &&
        isSharpEngineTest(test.file) &&
        /real engine/i.test(`${test.fullName ?? ''} ${test.title ?? ''}`)
      ) {
        problems.push(
          `REQUIRE_REAL_SHARP=1 but skipped real-Sharp test: ${summary.package} :: ${test.fullName ?? test.title}`,
        );
      }
    }
  }
  return problems;
}

export function formatReport(summaries, env = process.env) {
  const lines = [];
  lines.push('test-report: per-package results');
  for (const s of summaries) {
    lines.push(
      `  ${s.package.padEnd(24)} passed=${s.passed} failed=${s.failed} skipped=${s.skipped} total=${s.total}`,
    );
  }
  const totals = summaries.reduce(
    (acc, s) => ({
      passed: acc.passed + s.passed,
      failed: acc.failed + s.failed,
      skipped: acc.skipped + s.skipped,
      total: acc.total + s.total,
    }),
    { passed: 0, failed: 0, skipped: 0, total: 0 },
  );
  lines.push(
    `  TOTAL                    passed=${totals.passed} failed=${totals.failed} skipped=${totals.skipped} total=${totals.total}`,
  );
  const skipped = summaries.flatMap((s) => s.tests.filter((t) => t.status === 'skipped'));
  if (skipped.length > 0) {
    lines.push('  Optional-engine skips:');
    for (const t of skipped) {
      lines.push(`    - ${t.package}: ${t.title} (${basename(t.file)})`);
    }
  } else {
    lines.push('  Optional-engine skips: none');
  }
  const requireFfmpeg = env.REQUIRE_REAL_FFMPEG === '1' || env.REQUIRE_REAL_ENGINES === '1';
  const requireSharp = env.REQUIRE_REAL_SHARP === '1';
  lines.push('  Coverage modes:');
  lines.push(
    `    - Node unit/integration: actual (workspace packages, all nine tarballs covered by consumer/pack gates)`,
  );
  lines.push(
    `    - Optional FFmpeg: ${requireFfmpeg ? 'required fail-closed (REQUIRE_REAL_FFMPEG=1)' : 'actual when ffmpeg is on PATH; otherwise reported skips'}`,
  );
  lines.push(
    `    - Optional Sharp: ${requireSharp ? 'required fail-closed (REQUIRE_REAL_SHARP=1)' : 'optional out-of-graph; absent peer skip reported'}`,
  );
  lines.push(
    '    - Browser: actual Chromium via pnpm test:browser; Docker/SEA: actual in CI; Android: UNVERIFIED (opt-in harness); browser FFmpeg WASM core: unverified/simulated wrapper contract only',
  );
  return lines.join('\n');
}

export function validatePackageTestScripts(packages) {
  const problems = [];
  for (const pkg of packages) {
    if (typeof pkg?.test !== 'string' || pkg.test.trim().length === 0) {
      problems.push(`${pkg?.name ?? '(unnamed package)'}: publishable package has no test script`);
    }
  }
  return problems;
}

export function validateSummaryCoverage(packages, summaries) {
  const problems = [];
  const byName = new Map(summaries.map((summary) => [summary.package, summary]));
  for (const pkg of packages) {
    const summary = byName.get(pkg.name);
    if (!summary) {
      problems.push(`${pkg.name}: missing Vitest summary`);
      continue;
    }
    if (summary.total === 0) {
      problems.push(`${pkg.name}: Vitest reported zero tests`);
    }
  }
  return problems;
}

export function discoverPackages(rootDir = ROOT) {
  const packagesDir = join(rootDir, 'packages');
  return readdirSync(packagesDir)
    .sort()
    .map((dir) => {
      const pkgPath = join(packagesDir, dir, 'package.json');
      if (!existsSync(pkgPath)) return null;
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
      if (pkg.private === true) return null;
      return {
        name: pkg.name,
        dir: join(packagesDir, dir),
        test: typeof pkg.scripts?.test === 'string' ? pkg.scripts.test : null,
      };
    })
    .filter(Boolean);
}

function runTests() {
  const packages = discoverPackages();
  const tmp = mkdtempSync(join(tmpdir(), 'toolkit-test-report-'));
  const summaries = [];
  let failed = false;
  const scriptProblems = validatePackageTestScripts(packages);
  if (scriptProblems.length > 0) {
    console.error('test-report: FAIL (package test scripts)');
    for (const problem of scriptProblems) console.error(`  - ${problem}`);
    failed = true;
  }
  try {
    for (const pkg of packages) {
      if (!pkg.test) continue;
      const reportPath = join(tmp, `${pkg.name.replace(/[^a-z0-9]+/gi, '-')}.json`);
      const result = spawnSync(
        'pnpm',
        [
          '--filter',
          pkg.name,
          'exec',
          'vitest',
          'run',
          '--reporter=json',
          `--outputFile=${reportPath}`,
        ],
        { cwd: ROOT, encoding: 'utf8', env: process.env, maxBuffer: 32 * 1024 * 1024 },
      );
      if (!existsSync(reportPath)) {
        console.error(`test-report: FAIL (${pkg.name}: Vitest JSON report was not produced)`);
        if (result.stderr) console.error(result.stderr.slice(-2000));
        failed = true;
        continue;
      }
      const json = JSON.parse(readFileSync(reportPath, 'utf8'));
      const summary = parseVitestJson(json, pkg.name);
      summaries.push(summary);
      if (result.status !== 0 || summary.failed > 0) failed = true;
    }
    console.log(formatReport(summaries, process.env));
    const coverageProblems = validateSummaryCoverage(
      packages.filter((pkg) => typeof pkg.test === 'string' && pkg.test.trim().length > 0),
      summaries,
    );
    if (coverageProblems.length > 0) {
      console.error('test-report: FAIL (summary coverage)');
      for (const problem of coverageProblems) console.error(`  - ${problem}`);
      failed = true;
    }
    const problems = evaluateSkipPolicy(summaries, process.env);
    if (problems.length > 0) {
      console.error('test-report: FAIL (skip policy)');
      for (const p of problems) console.error(`  - ${p}`);
      failed = true;
    }
    const totalFailed = summaries.reduce((n, s) => n + s.failed, 0);
    if (totalFailed > 0) {
      console.error(`test-report: FAIL (${totalFailed} failed tests)`);
      for (const s of summaries) {
        for (const t of s.tests.filter((x) => x.status === 'failed')) {
          console.error(`  - ${s.package}: ${t.title} (${basename(t.file)})`);
        }
      }
    }
    if (!failed) console.log('test-report: PASS');
    process.exitCode = failed ? 1 : 0;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) runTests();
