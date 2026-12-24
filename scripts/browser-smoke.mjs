#!/usr/bin/env node
/**
 * Browser smoke test: bundles the core ESM build with esbuild and runs it in
 * headless Chromium. Verifies the package works in a real browser runtime
 * (Blob, DataView, TextDecoder, AbortController) with no Node globals.
 *
 * Chrome discovery: $CHROME_PATH, then `chromium`/`google-chrome-stable` on
 * PATH, then a Playwright-installed Chromium. CI installs Playwright chromium.
 */
import { execFileSync, execSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const ROOT = resolve(import.meta.dirname, '..');
const TMP = join(ROOT, 'scripts', '.tmp', 'browser');

function findChrome() {
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH))
    return process.env.CHROME_PATH;
  for (const bin of ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser']) {
    try {
      const p = execSync(`command -v ${bin}`, { encoding: 'utf8' }).trim();
      if (p) return p;
    } catch {}
  }
  // Playwright's bundled chromium.
  const base =
    process.env.PLAYWRIGHT_BROWSERS_PATH || join(process.env.HOME ?? '', '.cache', 'ms-playwright');
  if (existsSync(base)) {
    for (const dir of readdirSync(base)) {
      for (const exe of [
        join(base, dir, 'chrome-linux', 'chrome'),
        join(base, dir, 'chrome-linux64', 'chrome'),
        join(base, dir, 'chrome-linux64', 'headless_shell'),
      ]) {
        if (existsSync(exe)) return exe;
      }
    }
  }
  return null;
}

const chrome = findChrome();
if (!chrome) {
  console.error(
    'No Chromium/Chrome found. Set CHROME_PATH or run: pnpm exec playwright install chromium',
  );
  process.exit(2);
}

if (
  !existsSync(join(ROOT, 'packages/core/dist/index.mjs')) ||
  !existsSync(join(ROOT, 'packages/image/dist/browser.mjs'))
) {
  console.log('dist missing — building first');
  execFileSync('pnpm', ['build'], { cwd: ROOT, stdio: 'inherit' });
}

rmSync(TMP, { recursive: true, force: true });
mkdirSync(TMP, { recursive: true });

const bundle = join(TMP, 'smoke.bundle.mjs');
execFileSync(
  process.execPath,
  [
    join(ROOT, 'node_modules', 'esbuild', 'bin', 'esbuild'),
    join(ROOT, 'scripts', 'browser-smoke-entry.mjs'),
    '--bundle',
    '--format=esm',
    '--platform=browser',
    '--target=chrome116',
    `--alias:@leviro/toolkit-core=${join(ROOT, 'packages', 'core', 'dist', 'index.mjs')}`,
    `--alias:@leviro/toolkit-text=${join(ROOT, 'packages', 'text', 'dist', 'index.mjs')}`,
    `--alias:@leviro/toolkit-data=${join(ROOT, 'packages', 'data', 'dist', 'index.mjs')}`,
    `--alias:@leviro/toolkit-data/json=${join(ROOT, 'packages', 'data', 'dist', 'json.mjs')}`,
    `--alias:@leviro/toolkit-data/csv=${join(ROOT, 'packages', 'data', 'dist', 'csv.mjs')}`,
    `--alias:@leviro/toolkit-data/yaml=${join(ROOT, 'packages', 'data', 'dist', 'yaml.mjs')}`,
    `--alias:@leviro/toolkit-data/xml=${join(ROOT, 'packages', 'data', 'dist', 'xml.mjs')}`,
    `--alias:@leviro/toolkit-image=${join(ROOT, 'packages', 'image', 'dist', 'index.mjs')}`,
    `--alias:@leviro/toolkit-image/browser=${join(ROOT, 'packages', 'image', 'dist', 'browser.mjs')}`,
    `--alias:@leviro/toolkit-image/node-sharp=${join(ROOT, 'packages', 'image', 'dist', 'node-sharp.mjs')}`,
    `--alias:@leviro/toolkit-image/manifest=${join(ROOT, 'packages', 'image', 'dist', 'manifest.mjs')}`,
    `--alias:@leviro/toolkit-pdf=${join(ROOT, 'packages', 'pdf', 'dist', 'index.mjs')}`,
    '--loader:.pdf=dataurl',
    `--outfile=${bundle}`,
  ],
  { cwd: ROOT, stdio: 'inherit' },
);

const html = `<!doctype html><html><head><meta charset="utf-8"><title>RUNNING</title></head>
<body><ul id="out"></ul><script type="module" src="./smoke.bundle.mjs"></script></body></html>`;
writeFileSync(join(TMP, 'smoke.html'), html);

const browser = await chromium.launch({
  executablePath: chrome,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--allow-file-access-from-files'],
});
let dom = '';
const pageErrors = [];
try {
  const page = await browser.newPage();
  page.on('pageerror', (err) => pageErrors.push(err?.message ?? String(err)));
  await page.goto(`file://${join(TMP, 'smoke.html')}`);
  await page.waitForFunction(() => document.title !== 'RUNNING', undefined, { timeout: 30_000 });
  dom = await page.evaluate(() => `${document.title}\n${document.body.innerHTML}`);
} finally {
  await browser.close();
}

if (pageErrors.length > 0) {
  console.error(`Browser smoke page errors:\n${pageErrors.join('\n')}`);
}

const items = [...dom.matchAll(/<li data-result="(PASS|FAIL)">([^<]*)<\/li>/g)].map((m) => [
  m[1],
  m[2],
]);
if (items.length === 0) {
  console.error(`Browser smoke produced no results. DOM was:\n${dom.slice(0, 2000)}`);
  process.exit(1);
}

let failed = 0;
for (const [status, name] of items) {
  console.log(`  ${status}  ${name}`);
  if (status === 'FAIL') failed++;
}

if (failed > 0 || !dom.includes('SMOKE PASS')) {
  console.error(`browser smoke: FAIL (${failed} failed)`);
  process.exit(1);
}
console.log(`browser smoke: PASS (${items.length} checks in headless Chromium)`);
