#!/usr/bin/env node
import { readFileSync } from 'node:fs';
/**
 * PDF operation benchmarks (dev tool — not part of verify; timings are
 * machine-dependent and would make CI flaky).
 *
 * Measures the operations a caller actually chains: inspect a real fixture,
 * merge N-page documents, chunk-split, organize, and strict range parsing.
 * Numbers go in the PR description / release notes, not in assertions.
 *
 * Run: pnpm build && node scripts/pdf-bench.mjs
 */
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import {
  inspectPdf,
  mergePdf,
  organizePdf,
  parsePageRanges,
  splitPdf,
} from '../packages/pdf/dist/index.mjs';

const ROOT = resolve(import.meta.dirname, '..');
// pdf-lib is a dependency of the pdf package, not the root — resolve it
// from the package's own context.
const require = createRequire(join(ROOT, 'packages', 'pdf', 'package.json'));
const { PDFDocument, StandardFonts } = require('pdf-lib');

async function makePages(pageCount, pageBytes = 0) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pageCount; i++) {
    const page = doc.addPage([600, 800]);
    page.drawText(`page ${i}`, { x: 10, y: 750, size: 12, font });
    if (pageBytes > 0) {
      for (let r = 0; r < pageBytes; r++) {
        page.drawRectangle({ x: (r * 7) % 500, y: (r * 13) % 700, width: 8, height: 8 });
      }
    }
  }
  return doc.save();
}

function stats(label, samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
  console.log(
    `${label.padEnd(46)} median ${median.toFixed(1).padStart(8)} ms   mean ${mean.toFixed(1).padStart(8)} ms   (n=${samples.length})`,
  );
  return { median, mean };
}

async function timed(label, iterations, fn) {
  const samples = [];
  for (let i = 0; i < iterations; i++) {
    const t = performance.now();
    await fn();
    samples.push(performance.now() - t);
  }
  return stats(label, samples);
}

const results = {};
const native = new Uint8Array(readFileSync(join(ROOT, 'packages/pdf/test/fixtures/native.pdf')));

console.log(`== @leviro/toolkit-pdf benchmarks (node ${process.version}) ==\n`);

results.inspectFixture = await timed('inspectPdf(native.pdf, 1 page)', 50, () =>
  inspectPdf(native),
);

const small = await makePages(10);
results.merge10 = await timed('mergePdf(×5 of 10-page doc = 50 pages)', 10, () =>
  mergePdf(Array.from({ length: 5 }, () => small)),
);

const big = await makePages(200);
results.merge200x3 = await timed('mergePdf(×3 of 200-page doc = 600 pages)', 5, () =>
  mergePdf([big, big, big]),
);

results.splitChunks = await timed('splitPdf(200-page, chunkPages=10 → 20 parts)', 5, () =>
  splitPdf(big, { chunkPages: 10 }),
);

results.splitExtract = await timed("splitPdf(200-page, ranges '1-100')", 5, () =>
  splitPdf(big, { ranges: '1-100' }),
);

results.organize200 = await timed('organizePdf(200-page reverse + rotate)', 5, () =>
  organizePdf(big, { order: Array.from({ length: 200 }, (_, i) => 199 - i), rotations: { 0: 90 } }),
);

results.ranges = await timed('parsePageRanges("1-1000,1001-2000") (no I/O)', 200, () =>
  parsePageRanges(
    `${Array.from({ length: 200 }, (_, i) => `${i * 10 + 1}-${i * 10 + 10}`).join(',')}`,
    { pageCount: 2000 },
  ),
);

const heavy = await makePages(50, 200); // ~content-heavy pages
console.log(`\ncontent-heavy fixture: ${(heavy.byteLength / 1024).toFixed(0)} kB, 50 pages`);
results.mergeHeavy = await timed('mergePdf(×2 content-heavy 50-page docs)', 5, () =>
  mergePdf([heavy, heavy]),
);

console.log('\nDone. (Median of small n; treat as order-of-magnitude.)');
