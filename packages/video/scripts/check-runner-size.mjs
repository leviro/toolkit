// Raw-byte budget for the node-ffmpeg subpath, chained after `size-limit`.
//
// Why this is not a size-limit entry: size-limit's bundler plugins (rolldown
// locally, esbuild/webpack depending on resolution) cannot resolve the
// `node:` builtins the built file imports — tsup/esbuild 0.28 strips the
// `node:` prefix from the output, and the bundlers then treat `child_process`
// as an unresolvable package. The `ignore` option that would externalize them
// only exists in some plugin generations, which made the CI packaging job
// fail on one runner and pass on another. A raw-file assertion is
// plugin-agnostic and measures exactly the bytes a consumer downloads.
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const LIMIT_BYTES = 12 * 1024;
const file = fileURLToPath(new URL('../dist/node-ffmpeg.mjs', import.meta.url));

let size;
try {
  size = statSync(file).size;
} catch {
  console.error('node-ffmpeg size check: dist/node-ffmpeg.mjs missing — run the build first.');
  process.exit(1);
}

if (size > LIMIT_BYTES) {
  console.error(`node-ffmpeg subpath is ${size} bytes, over the ${LIMIT_BYTES}-byte budget.`);
  process.exit(1);
}
// The bundle must stay engine-free: no FFmpeg/WASM import may appear. The
// runner spawns a caller-supplied binary; anything else would be a design
// break, not just a size regression.
const source = readFileSync(file, 'utf8');
for (const banned of ['@ffmpeg/ffmpeg', 'ffmpeg-static', '.wasm']) {
  if (source.includes(banned)) {
    console.error(`node-ffmpeg subpath references ${banned} — the runner must stay engine-free.`);
    process.exit(1);
  }
}
console.log(`node-ffmpeg subpath: ${size} bytes (budget ${LIMIT_BYTES}), engine-free.`);
