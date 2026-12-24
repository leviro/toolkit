// Raw-byte budget for the node-ffmpeg subpath, chained after `size-limit`.
//
// Why this is not a size-limit entry: size-limit's bundler plugins (rolldown
// locally, esbuild/webpack depending on resolution) cannot resolve the
// `node:` builtins the built file imports — tsup/esbuild 0.28 strips the
// `node:` prefix from the output, and the bundlers then treat `child_process`
// as an unresolvable package. A raw-file assertion is plugin-agnostic and
// measures the exact bytes of `dist/node-ffmpeg.mjs` PLUS all transitive
// relative chunks (`dist/chunk-*.mjs`) it imports, scanning every reachable
// file for banned engine dependencies.
import { readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Sum of dist/node-ffmpeg.mjs + transitive local chunks (split by tsup when
// sharing runner-utils with browser-ffmpeg).
const LIMIT_BYTES = 24 * 1024;
const entryFile = fileURLToPath(new URL('../dist/node-ffmpeg.mjs', import.meta.url));

const RELATIVE_IMPORT_RE =
  /(?:import|export)\s+(?:[^'"]*from\s+)?['"](\.[^'"]+)['"]|import\(\s*['"](\.[^'"]+)['"]\s*\)/g;
const BANNED_STRINGS = ['@ffmpeg/ffmpeg', 'ffmpeg-static', '.wasm'];

const visited = new Set();
const queue = [entryFile];
let totalBytes = 0;

while (queue.length > 0) {
  const file = queue.shift();
  if (!file || visited.has(file)) continue;
  visited.add(file);

  let size;
  let source;
  try {
    size = statSync(file).size;
    source = readFileSync(file, 'utf8');
  } catch {
    console.error(`node-ffmpeg size check: missing built file ${file} — run the build first.`);
    process.exit(1);
  }

  totalBytes += size;
  for (const banned of BANNED_STRINGS) {
    if (source.includes(banned)) {
      console.error(`${file} references ${banned} — the runner must stay engine-free.`);
      process.exit(1);
    }
  }

  for (const match of source.matchAll(RELATIVE_IMPORT_RE)) {
    const spec = match[1] ?? match[2];
    if (spec) {
      queue.push(resolve(dirname(file), spec));
    }
  }
}

if (totalBytes > LIMIT_BYTES) {
  console.error(
    `node-ffmpeg subpath (${visited.size} file(s)) is ${totalBytes} bytes, over the ${LIMIT_BYTES}-byte budget.`,
  );
  process.exit(1);
}
console.log(
  `node-ffmpeg subpath (${visited.size} file(s)): ${totalBytes} bytes (budget ${LIMIT_BYTES}), engine-free.`,
);
