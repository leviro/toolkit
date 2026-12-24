#!/usr/bin/env node
/**
 * Real headless Chromium smoke test.
 *
 * Bundles the browser entry with esbuild and serves it (with generated image
 * fixtures and the local pdfjs-dist worker) over a loopback HTTP server so
 * fetch, Canvas/ImageBitmap, and module Web Workers run in a real browser
 * origin. Verifies core/text/data, image Canvas pixel transforms, PDF.js
 * worker rendering/text extraction, and the PDF pipeline with no Node globals.
 *
 * Chrome discovery: $CHROME_PATH, then `chromium`/`google-chrome-stable` on
 * PATH, then a Playwright-installed Chromium. CI installs Playwright chromium.
 * Exit codes: 0 pass, 1 failure, 2 browser missing (unless REQUIRE_BROWSER=1,
 * which fails closed for CI).
 */
import { execFileSync, execSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve, sep } from 'node:path';
import { chromium } from 'playwright';
import { buildPatternPng } from './consumer-fixtures.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const TMP = join(ROOT, 'scripts', '.tmp', 'browser');

function findChrome() {
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  for (const bin of ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser']) {
    try {
      const p = execSync(`command -v ${bin}`, { encoding: 'utf8' }).trim();
      if (p) return p;
    } catch {}
  }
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
  process.exit(process.env.REQUIRE_BROWSER === '1' ? 1 : 2);
}

const requiredDist = [
  ['core', 'index.mjs'],
  ['text', 'index.mjs'],
  ['data', 'index.mjs'],
  ['image', 'index.mjs'],
  ['image', 'browser.mjs'],
  ['image', 'browser.mjs'],
  ['pdf', 'index.mjs'],
  ['pdf', 'browser-render.mjs'],
  ['pdf', 'text-extract.mjs'],
];
if (requiredDist.some(([pkg, file]) => !existsSync(join(ROOT, 'packages', pkg, 'dist', file)))) {
  console.log('dist missing — building first');
  execFileSync('pnpm', ['build'], { cwd: ROOT, stdio: 'inherit' });
}

rmSync(TMP, { recursive: true, force: true });
mkdirSync(TMP, { recursive: true });

const patternPng = buildPatternPng({ width: 16, height: 16 });
const transparentPng = buildPatternPng({ width: 16, height: 16, transparent: true });
const fixtures = {
  patternPngDataUrl: `data:image/png;base64,${Buffer.from(patternPng).toString('base64')}`,
  transparentPngDataUrl: `data:image/png;base64,${Buffer.from(transparentPng).toString('base64')}`,
};

const workerCandidate = join(
  ROOT,
  'packages',
  'pdf',
  'node_modules',
  'pdfjs-dist',
  'legacy',
  'build',
  'pdf.worker.mjs',
);
if (!existsSync(workerCandidate)) {
  console.error('browser smoke: FAIL (local pdfjs-dist legacy worker not installed)');
  process.exit(1);
}
copyFileSync(realpathSync(workerCandidate), join(TMP, 'pdf.worker.mjs'));

const bundle = join(TMP, 'smoke.bundle.mjs');
try {
  execFileSync(
    process.execPath,
    [
      join(ROOT, 'node_modules', 'esbuild', 'bin', 'esbuild'),
      join(ROOT, 'scripts', 'browser-smoke-entry.mjs'),
      '--bundle',
      '--format=esm',
      '--platform=browser',
      '--target=chrome116',
      '--log-level=error',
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
      `--alias:@leviro/toolkit-pdf/browser-render=${join(ROOT, 'packages', 'pdf', 'dist', 'browser-render.mjs')}`,
      `--alias:@leviro/toolkit-pdf/text-extract=${join(ROOT, 'packages', 'pdf', 'dist', 'text-extract.mjs')}`,
      `--alias:pdfjs-dist=${join(ROOT, 'packages', 'pdf', 'node_modules', 'pdfjs-dist')}`,
      '--external:sharp',
      '--loader:.pdf=dataurl',
      `--outfile=${bundle}`,
    ],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] },
  );
} catch (error) {
  console.error(
    `browser smoke: FAIL (bundle)\n${error.stdout ?? ''}${error.stderr ?? error.message}`,
  );
  process.exit(1);
}

const html = `<!doctype html><html><head><meta charset="utf-8"><title>RUNNING</title></head>
<body><ul id="out"></ul>
<script>window.__BROWSER_FIXTURES__ = ${JSON.stringify(fixtures)};</script>
<script type="module" src="./smoke.bundle.mjs"></script></body></html>`;
writeFileSync(join(TMP, 'smoke.html'), html);

const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.pdf': 'application/pdf',
};
const server = createServer((req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
    const file = resolve(TMP, `.${pathname}`);
    if (!file.startsWith(`${TMP}${sep}`) || !existsSync(file)) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    const ext = file.slice(file.lastIndexOf('.'));
    res.writeHead(200, {
      'content-type': contentTypes[ext] ?? 'application/octet-stream',
      'cache-control': 'no-store',
    });
    res.end(readFileSync(file));
  } catch {
    res.writeHead(500);
    res.end('error');
  }
});

await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
const address = server.address();
const port = typeof address === 'object' && address ? address.port : 0;

let dom = '';
const pageErrors = [];
try {
  const browser = await chromium.launch({
    executablePath: chrome,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  try {
    const page = await browser.newPage();
    page.on('pageerror', (err) => pageErrors.push(err?.message ?? String(err)));
    await page.goto(`http://127.0.0.1:${port}/smoke.html`);
    await page.waitForFunction(() => document.title !== 'RUNNING', undefined, {
      timeout: 120_000,
    });
    dom = await page.evaluate(() => `${document.title}\n${document.body.innerHTML}`);
  } finally {
    await browser.close();
  }
} catch (error) {
  console.error(`browser smoke: FAIL (chromium)\n${error?.message ?? error}`);
  process.exitCode = 1;
} finally {
  server.close();
}

if (pageErrors.length > 0) {
  console.error(`Browser smoke page errors:\n${pageErrors.join('\n')}`);
  process.exitCode = 1;
}

if (dom) {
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
}
