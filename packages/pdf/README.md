# @leviro/toolkit-pdf

Zero-UI PDF toolkit: **merge, split, organize, inspect**, validated **page-range
parsing**, and bounded **image-to-PDF assembly** (`jpegForPdf`,
`rasterWithinBudget`, `imagesToPdf`) — one consistent binary contract for
Browser and Node.js. Engine: [pdf-lib](https://github.com/Hopding/pdf-lib),
fully inlined. No native dependencies, no remote services, works offline — in
a worker, a script, or a bundle.

Two opt-in subpaths add **PDF text extraction** (`/text-extract`) and
**PDF→PNG page rendering** (`/browser-render`) through the optional peer
[`pdfjs-dist`](https://github.com/mozilla/pdf.js) (Apache-2.0), lazy-loaded and
never bundled with the root entry. `/manifest` exposes static descriptors.

```sh
npm install @leviro/toolkit-pdf

# Only if you use /browser-render or /text-extract (the root entry never needs it):
npm install pdfjs-dist   # >=6.2.108 <7
```

```ts
import {
  mergePdf,
  splitPdf,
  splitPdfMany,
  organizePdf,
  inspectPdf,
  parsePageRanges,
  imagesToPdf,
  jpegForPdf,
  rasterWithinBudget,
} from '@leviro/toolkit-pdf';

// Every input: Uint8Array | ArrayBuffer | ArrayBufferView | Blob.
// Every output: Uint8Array.

const merged = await mergePdf([pdfA, pdfB]); // input order, all pages
const part = await splitPdf(pdf, { ranges: '1-3,7' }); // one document
const parts = await splitPdf(pdf, { chunkPages: 10 }); // Uint8Array[]
const grouped = await splitPdfMany(pdf, { ranges: ['1-3', '4-6,9'] }); // parse once → Uint8Array[]
const organized = await organizePdf(pdf, {
  order: [2, 0, 1, 1], // 0-based source pages: reorder, drop, duplicate
  rotations: { 0: 90 }, // extra degrees per SOURCE page
});
const info = await inspectPdf(pdf);
// → { byteSize, version: '1.7', encrypted, pageCount, pages: [{index,width,height,rotation}], metadata }

parsePageRanges('1-3,5', { pageCount: 10 }); // [0, 1, 2, 4] — strict by default

// Images → PDF: compliant JPEG/PNG pass through the pure-JS path; anything
// else needs an injected engine/decoder or the optional `sharp` peer.
const pdf = await imagesToPdf([photoJpeg, scanPng], { pageSize: 'a4', margin: 18 });
const jpeg = await jpegForPdf(rawBytes, { width: 1200, height: 1600 });
const normalized = await rasterWithinBudget(rawBytes, { format: 'png', maxPixels: 4_000_000 });
```

## Page ranges

`parsePageRanges(spec, { pageCount, strict?, maxIndices? })` returns
**zero-based** indices. `1`-based in, comma-separated chunks, `-` or `:`
ranges (`"1-3,5,8"`, `"1:3, 8"`). `pageCount` and `maxIndices` must be
non-negative **safe integers** (`INVALID_INPUT` otherwise) in both modes.

- **Strict (default):** every chunk must be a bare integer or range.
  Out-of-page numbers, reversed ranges, `"3abc"`, and `1-2-3` are typed
  `MALFORMED_INPUT` errors naming the chunk. Expansion past `maxIndices` is
  `LIMIT_EXCEEDED`.
- **`{ strict: false }`:** byte-parity (reference-pinned) — silently skips invalid
  chunks, accepts prefix numbers (`"3abc"` → 3), truncates mid-range at
  `maxIndices` (and may return `maxIndices + 1` entries, a quirk
  reproduced deliberately and pinned by tests). Prefer strict for new code.

## Operations

### `mergePdf(inputs, options?)`

Copies every page of every input into one document, in input order — the
page-order contract is pinned by tests with per-page-unique geometries and
real fixtures. `inputs` must be non-empty; at most `limits.maxFiles`
documents (default 300).

### `splitPdf(input, options)`

Two shapes, chosen by options:

- `{ ranges: '1-3,5' }` → **one** `Uint8Array` with the selected pages in
  spec order (duplicates honoured). Ranges validate strictly by default;
  `tolerant: true` switches to the tolerant semantics above. An empty
  selection is `INVALID_INPUT`. The output page count is hard-capped at
  `maxPages` **regardless of mode** — including tolerant mode, whose
  truncation quirk can return one index past a cap (a parsing curiosity of
  `parsePageRanges`, never a budget exemption).
- `{ chunkPages: n }` → **`Uint8Array[]`** of at most `n` pages each, in
  page order. Output is bounded on **both** axes:
  `maxOutputBytes` is the per-part cap, and `maxTotalOutputBytes` (default
  400 MB = 2× the per-part budget) is the **cumulative** cap — after each
  part is serialized, the running sum is enforced _before the part is
  retained_. **Honest caveat:** serialization is atomic and cannot be
  interrupted, so the cumulative check runs after a part's bytes exist;
  the transient memory bound is `maxTotalOutputBytes` + one in-flight part
  (≤ `maxOutputBytes`), not the budget alone.

### `splitPdfMany(input, options)`

Parses the input PDF **once** and returns **`Uint8Array[]`** — one output
document per range spec in `options.ranges` (non-empty `string[]`). Shares
`splitPdf`'s range validation (`tolerant?: boolean`, strict by default) and
guard rails:

- Every range group is validated and expanded **before** copying begins, so
  a malformed spec (`MALFORMED_INPUT`), empty selection (`INVALID_INPUT`), or
  page-budget overflow (`LIMIT_EXCEEDED`) fails immediately without partial
  serialization work.
- Output page count is capped at `maxPages` both **per group** (even in
  `tolerant: true` mode) and **cumulatively across all groups**.
- Output bytes are capped at `maxOutputBytes` **per part** and
  `maxTotalOutputBytes` **cumulatively** before each part is retained (same
  atomic-save transient bound as chunked `splitPdf`).
- Reports one `process` progress event per output part and checks
  cancellation/timeout before and after each copy and save.

### `organizePdf(input, plan, options?)`

`plan.order` is the output sequence of 0-based source page indices —
reorder, drop (omit), duplicate (repeat). `plan.rotations` maps a source
page to extra degrees, composed on its stored rotation
(`(existing + delta)` normalized to 0..359 — correct for any delta; a
plain `(a + d + 360) % 360` only works in `[-360, 360)`). Out-of-range
indices are `INVALID_INPUT` naming the index.

### `inspectPdf(input, options?)`

Page count, per-page geometry (points, rotation normalized 0..359), header
version, and an `encrypted` verdict. **Never throws on encryption** — an
encrypted document comes back as
`{ encrypted: true, pageCount: null, pages: [], metadata: null }` with the
byte size and version still sniffed from the header: pdf-lib cannot decrypt
encrypted PDFs, so this is the honest maximum, and it is the tool that tells
your users _why_ the other operations refuse the file. Encryption is
detected **structurally** — pdf-lib parses the trailer, finds `/Encrypt`,
and raises its own error, which maps to `ENCRYPTED_INPUT`; no raw-byte token
scanning is involved (an encrypted file so damaged that parsing fails before
the trailer is read is reported as `MALFORMED_INPUT` like any other
unreadable file).

`metadata` is the document's **original** Info dict, exactly as stored:
the load passes `updateMetadata: false`, because pdf-lib's default
_re-stamps_ `ModDate`/`Producer` at load time. (`save()` never restamps;
output documents created by the mutating operations carry pdf-lib's
creation stamp, as any generated PDF would.)

## Images → PDF

Three root-entry helpers, all with the same typed-error, abort/timeout, and
limit contracts as the PDF operations. pdf-lib can embed **only JPEG and
PNG**; any other format (WebP, GIF, TIFF, AVIF/HEIF) is converted through an
engine or rejected with a typed error — never silently passed through.

Pixel work is opt-in: pass `engine` / `decodeImage`, or install the optional
`sharp` peer so `@leviro/toolkit-image/node-sharp` can run. Without any
engine, compliant JPEG/PNG inputs within budget still work in pure JS; inputs
needing resize or conversion throw `ENGINE_MISSING` naming what to install.
`sharp` is **not** installed or bundled by this package (its prebuilt libvips
binaries are LGPL-3.0).

### `jpegForPdf(input, options?)` → `Promise<Uint8Array>`

Returns compliant **JPEG** bytes ready for `pdf-lib` embedding, within a pixel
budget. Options: `width`, `height`, `maxPixels` (default 40 MP), `quality`
(`1..100`, default 85), `engine`, `loadSharpEngine`, `limits`, `signal`,
`timeoutMs`.

- A compliant unrotated JPEG already within budget is stripped losslessly
  (EXIF/COM/APP metadata removed) with **no re-encode**.
- Rotated/ICC/CMYK/oversized JPEGs and all non-JPEG formats (PNG, WebP, GIF,
  TIFF, AVIF) go through the engine; without one, `jpegForPdf` on a PNG etc.
  throws `ENGINE_MISSING`.
- This differs from `@leviro/toolkit-image`'s `jpegForPdf`, which returns
  `null` instead of throwing when lossless stripping is not possible.

### `rasterWithinBudget(input, budgetAndOptions, options?)` → `Promise<RasterBudgetResult>`

Normalizes/resizes so the output fits `{ width?, height?, maxPixels? }`
without upscaling and is PDF-embeddable. The second argument accepts budget
and options together (`format?: 'jpeg' | 'png'`, `quality`, `engine`,
`loadSharpEngine`, `limits`, `signal`, `timeoutMs`); an optional third options
object is merged over it.

- Default `format`: JPEG stays JPEG; everything else becomes PNG.
- Fast paths: a PNG already within budget and desired as PNG is returned
  **unchanged** (ancillary chunks/metadata are not stripped); a JPEG already
  within budget and desired as JPEG is losslessly stripped as above.
- Engine output is **verified**, not trusted: byte caps, container header,
  requested format, pixel area, and width/height budget are all re-checked;
  a mismatching engine result throws `PROCESSING_FAILED` /
  `PIXEL_LIMIT_EXCEEDED` / `UNSUPPORTED_FORMAT`.
- Result: `{ bytes, format, mime, width, height, originalWidth, originalHeight, resized }`.

### `imagesToPdf(inputs, options?)` → `Promise<Uint8Array>`

Assembles N images (one page each) into a PDF via `pdf-lib`. Options:
`pageSize` (`'fit'` default, `'a4'`, `'a4-landscape'`), `imageFit`
(`'contain'` default, `'scale-down'`), `margin` (`0..200` pt, default 0),
`budget` (`{ width?, height?, maxPixels? }`), `decodeImage`, `engine`,
`loadSharpEngine`, `quality`, `limits`, `signal`, `timeoutMs`, `onProgress`.

- **Page presets (deliberately minimal):** `'fit'` makes each page exactly
  the normalized image's displayed pixel dimensions in points (swapped for
  EXIF orientations `5..8`) plus `2 × margin` — zero cropping, zero aspect
  mismatch (so a 3000 px image makes a 3000 pt page unless `budget` limits
  it). `'a4'` is `595.28 × 841.89` pt and `'a4-landscape'` is
  `841.89 × 595.28` pt (ISO 216); the image is centred in the printable box
  (`page − 2 × margin`) using its displayed dimensions, aspect preserved,
  `'contain'` scaling up or down, `'scale-down'` never above 1 pt/px.
- **Default path** runs pure JS for compliant JPEG/PNG within budget,
  including JPEGs with EXIF orientation `2..8`: metadata is stripped
  losslessly, with no decoding, no re-encoding, and no raster engine.
- **Turning:** `autoOrient: true` follows the EXIF orientation (off by
  default, so stored pixels are placed as they are). `rotate` turns every
  image clockwise by a multiple of 90. Both are PDF page transforms. CMYK, ICC/Adobe color-transform, oversized, or non-JPEG/PNG
  inputs still require `engine` or the optional `sharp` peer.
- **Custom decoder:** `decodeImage(input, { index, signal, budget, limits })`
  returns `Uint8Array | { bytes, format? }`. Its result must be JPEG or PNG
  within the pixel/dimension and `maxOutputBytes` budgets; the declared
  `format` is verified against the magic bytes. `ToolkitError` codes pass
  through; other failures are wrapped as `PROCESSING_FAILED`.
- The library **never guesses decodability from file extensions** and performs
  no network I/O. Progress reports `validate`, then per-image `decode` +
  `process`, then `encode` + `complete`; cancellation is checked between
  images and before/after each decode/embed step.

### `inspectImageHeader(bytes)` → `Promise<InspectedImageHeader>`

Bounds-checked container header walk (no pixel decode) for JPEG, PNG, WebP,
GIF, TIFF, and AVIF/HEIF. Returns `{ format, rawWidth, rawHeight, width,
height, orientation }` (`rawWidth`/`rawHeight` are `null` for TIFF/AVIF, which
need an engine probe; `width`/`height` apply JPEG EXIF orientation `5..8`).
Non-images throw `UNSUPPORTED_FORMAT`; corrupt/truncated headers throw
`MALFORMED_INPUT`.

### `planRasterWithinBudget(source, budget?)` → `RasterPlan`

Pure geometry, synchronous, no engine: computes `{ width, height,
originalWidth, originalHeight, resized }` that fits `{ width?, height?,
maxPixels? }` without upscaling, preserving aspect ratio and guaranteeing
`width × height ≤ maxPixels` (when given — otherwise the source area).

### Limits (all overridable per call; every limit must be a positive safe integer)

| Limit                 | Default    | Enforced                                                                                                                       |
| --------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `maxFileBytes`        | 60 MB      | **before parsing/decoding**, per input                                                                                         |
| `maxTotalBytes`       | 100 MB     | **before parsing/decoding**, cumulative across multi-input operations                                                          |
| `maxFiles`            | 300        | merge / `imagesToPdf` input count                                                                                              |
| `maxPages`            | 10,000     | per document and output — checked **before any copying/rendering**                                                             |
| `maxPixels`           | 40,000,000 | decoded/rendered pixel area (`width × height`), checked before pixel buffers or canvases exist                                 |
| `maxOutputBytes`      | 200 MB     | after `save()`/encoding, per returned artifact (also per decoded page/image)                                                   |
| `maxTotalOutputBytes` | 400 MB     | cumulative output for chunked splits, `splitPdfMany`, and `/browser-render`, checked before retention                          |
| `maxTextChars`        | 2,000,000  | `/text-extract` total characters in final `result.text` (including `hasEOL` and `\n\n` page separators), checked incrementally |

Defaults are conservative service-upload-style budgets, enforced with a
typed `ToolkitError` instead of an HTTP 413.

### Errors

One error class, `ToolkitError`, stable codes across the toolkit:
`INVALID_INPUT`, `UNSUPPORTED_FORMAT` (non-image, or a format pdf-lib cannot
embed), `MALFORMED_INPUT` (corrupt/truncated bytes, bad range spec),
`ENCRYPTED_INPUT`, `LIMIT_EXCEEDED`, `PIXEL_LIMIT_EXCEEDED`, `ENGINE_MISSING`,
`ABORTED`, `TIMEOUT`, `PROCESSING_FAILED`. The engine's own failure is
attached as `cause` where one exists.

### Progress and cancellation — what is and is not honest

Every operation accepts `signal`, `timeoutMs`, and `onProgress`:

- Progress events follow the core contract (`validate → decode → process →
  encode → complete`) with `completed`/`total`/`ratio` where the work is
  countable. A merge reports one `process` event **per copied page**; a
  chunked split, one per part; `imagesToPdf` reports per image; the pdfjs
  subpaths report per page. Ratios are derived from real counts, never
  estimated.
- Cancellation is checked **before and after every atomic operation**
  (parse, decode, embed, save) and between pages — the units of work a PDF
  operation actually has. An abort mid-merge/image loop throws `ABORTED` and
  returns nothing partial; an abort during a save still ends in
  `ABORTED`/`TIMEOUT` rather than handing back a document the caller already
  cancelled. A `timeoutMs` that fires mid-copy throws `TIMEOUT`.
- **Not** honest, stated plainly: a timeout cannot interrupt pdf-lib's
  synchronous parse of a single document, a single image decode, or an
  in-flight canvas PNG encode (no Web-standards runtime can interrupt
  synchronous JS); cancellation lands at the next boundary. The byte, pixel,
  and output caps are what keep each atomic step bounded. In
  `/browser-render`, an in-flight page render is additionally wired to
  PDF.js's `RenderTask.cancel()` so it can settle asynchronously as `ABORTED`.

## Subpaths

### `@leviro/toolkit-pdf/browser-render`

PDF page rasterization to PNG using optional peer `pdfjs-dist` (legacy build,
Apache-2.0). **No DOM ownership:** the caller injects canvas allocation.

```ts
import { renderPdfPages } from '@leviro/toolkit-pdf/browser-render';

const pages = await renderPdfPages(pdfBytes, {
  ranges: '1-2',
  scale: 2, // 2× of 72 dpi
  createCanvas: (width, height) => new OffscreenCanvas(width, height),
  workerSrc: new URL('pdfjs-dist/legacy/build/pdf.worker.mjs', import.meta.url).toString(),
});
// pages: [{ pageNumber, width, height, bytes /* verified PNG Uint8Array */ }]
```

- `createCanvas(width, height)` (required, sync or async) must return an
  object with writable `width`/`height` and `getContext('2d')`.
- `encodePng(canvas, { pageNumber, width, height })` is optional. Without it
  the default serializer tries `canvas.toBuffer('image/png')` (Node native
  canvas), then `convertToBlob({ type: 'image/png' })` (OffscreenCanvas), then
  `toBlob(callback, 'image/png')` (HTMLCanvasElement). Returned bytes are
  verified to be a PNG whose IHDR dimensions match the page.
- `ranges` / `tolerant` follow `parsePageRanges` per page (duplicates allowed
  and re-rendered; strict default). `scale` must be positive and finite.
- The page pixel area (`ceil(viewport.width) × ceil(viewport.height)`) is
  checked against `maxPixels` **before** `createCanvas` is called. Each PNG
  is checked against `maxOutputBytes` and the running total against
  `maxTotalOutputBytes`.
- Browsers must supply `workerSrc` (the URL of `pdfjs-dist`'s
  `legacy/build/pdf.worker.mjs`, resolved by your bundler or CDN) unless
  `GlobalWorkerOptions.workerSrc` was already set on the same legacy module.
  Node disables PDF.js's worker automatically, so `workerSrc` is optional
  there. Without `workerSrc` in a browser the call fails with `INVALID_INPUT`.
- Renders PDF page content with PDF.js's defaults (`verbosity: 0`,
  `disableFontFace: true`, `useSystemFonts: true`); it is a page rasterizer,
  not a PDF viewer — no viewer chrome, no text selection, no form editing
  (interactive form widgets render only as PDF.js draws them by default).
- Fidelity: rendering is PDF.js's rendering, including its known
  font/annotation quirks; encrypted documents requiring a password fail with
  `ENCRYPTED_INPUT`.

### `@leviro/toolkit-pdf/text-extract`

Plain-text extraction with the same optional peer.

```ts
import { extractPdfText } from '@leviro/toolkit-pdf/text-extract';

const result = await extractPdfText(pdfBytes, { ranges: '1-5' });
// result: { text, pages: [{ pageNumber, text, itemCount }], pageCount, extractedPageCount }
```

**Fidelity — read this before shipping it as "the text of the PDF":**

- Plain text only, in **PDF content-stream order** per page. This is **not**
  visual/layout reading order: multi-column documents and tables may
  interleave or appear in an order that differs from what the eye sees.
  Positioned text is discarded (use PDF.js's `transform` yourself if you need
  geometry).
- Raster-only pages (e.g. a scan) have no text layer and yield `''` — this is
  **not OCR**.
- PDF.js normalizes whitespace/ligatures via font `ToUnicode` maps; unusual
  encodings or missing glyph maps can drop or substitute characters, and
  malformed content streams may be partially recovered by PDF.js.
- `pages[i].text` is the canonical per-page result; items are concatenated
  directly and `hasEOL` items append `\n`. The convenience `text` joins page
  texts with a blank line (`\n\n`) — page boundaries are not inferred from
  content. Duplicate entries in `ranges` repeat pages and are counted in
  `extractedPageCount`, which can exceed `pageCount`.
- `maxPages` is enforced against the source document's page count before any
  page is read (and against selected output pages even in `tolerant` mode);
  `maxTextChars` is checked incrementally while accumulating item text and
  between-page `\n\n` separators (accounting for all characters in the final
  `result.text`, including duplicate ranges); `maxOutputBytes` is enforced
  incrementally on UTF-8 bytes as items and separators are accumulated.
- Documents requiring a password to open fail with `ENCRYPTED_INPUT`. PDF.js
  limitation: a document encrypted **only with an owner password** (empty
  user password) can be decrypted and processed by PDF.js instead of being
  rejected. Encryption is a non-goal; do not rely on this path for DRM or
  access control.

### `@leviro/toolkit-pdf/manifest`

Static metadata only — no engine imports, no pdf-lib, no pdfjs-dist:

```ts
import { manifest, PDF_TOOL_DESCRIPTORS } from '@leviro/toolkit-pdf/manifest';
```

Exports `PDF_TOOL_DESCRIPTORS` (also the default export and `manifest`), 13
`ToolDescriptor` entries: `pdf.merge`, `pdf.split`, `pdf.splitMany`, `pdf.organize`,
`pdf.inspect`, `pdf.parsePageRanges`, `pdf.imagesToPdf`, `pdf.jpegForPdf`,
`pdf.rasterWithinBudget`, `pdf.inspectImageHeader`,
`pdf.planRasterWithinBudget`, `pdf.browserRender`, `pdf.textExtract`.
`pure: true` marks the engine-independent operations; image helpers and the
pdfjs subpaths are `pure: false`, and the pdfjs descriptors carry a `$comment`
naming the optional peer.

### `pdfjs-dist` peer notes

- Optional peer: `pdfjs-dist >=6.2.108 <7` (Apache-2.0). Nothing is installed
  or bundled unless you add it. Missing package, or a package without
  `getDocument`, throws `ENGINE_MISSING` naming `pdfjs-dist`.
- Loaded lazily via literal dynamic `import('pdfjs-dist/legacy/build/pdf.mjs')`
  so bundlers can split/resolve it and Node resolves it at call time.
- Node.js: works on the package's Node 20 floor even though pdfjs-dist v6
  declares Node ≥22.13; the loaders lazily install non-enumerable,
  spec-shaped `Promise.withResolvers` and
  `ArrayBuffer.prototype.transferToFixedLength` shims ONLY when the host lacks
  them (never at import time, never from the root entry, and never
  overwriting native implementations; covered by the test suite and run on
  Node 20/22/24 in CI). Because `pdfjs-dist` evaluates these APIs in the
  shared ESM realm, global installation when absent on Node 20 is unavoidable
  without experimental VM loaders. Node disables Web Workers in PDF.js and
  uses its fake-worker ESM loader, so `workerSrc` is validated but not applied
  to `GlobalWorkerOptions.workerSrc` on Node (preventing browser URLs from
  breaking Node).
- Browsers: must provide `workerSrc` (or pre-configure
  `GlobalWorkerOptions.workerSrc` on the same legacy module). Because
  `GlobalWorkerOptions.workerSrc` is a module-global setting in `pdfjs-dist`
  with no per-call `getDocument` override, each call configures it
  synchronously right before `getDocument()`.
- Only the legacy build is used; it works in both runtimes and avoids
  duplicating a ~37 MB unpacked engine.
- Non-PDF bytes are rejected with `MALFORMED_INPUT` before the peer loads.
  Encrypted PDFs needing a password map `PasswordException` →
  `ENCRYPTED_INPUT`; parse/format failures map to `MALFORMED_INPUT`; PDF.js
  cancellation maps to `ABORTED`; worker configuration errors to
  `INVALID_INPUT`; other engine failures to `PROCESSING_FAILED`.

## Limits and honesty (memory)

pdf-lib parses the whole document in memory; there is no streaming mode.
The toolkit's bounds:

1. **Input byte caps before parsing** — the primary allocation bound. A
   document that fits under the cap cannot allocate beyond what the parser
   does with those bytes plus its object graph.
2. **Page budget before copying** — merges never materialise more than
   `maxPages`.
3. **Pixel budget before allocation** — image headers are walked and page
   viewports computed before any pixel buffer or canvas is created; an
   injection-style `width × height` bomb trips `PIXEL_LIMIT_EXCEEDED` first.
4. **Output cap after save/encode** — bounds what is returned, not what was
   transiently allocated. Documented, not pretended away.
5. **Cumulative chunk cap** (`maxTotalOutputBytes`) — enforced after each
   part's serialization and before retention. Because serialization is
   atomic, the transient peak is the cumulative budget **plus one
   in-flight part** (≤ `maxOutputBytes`); the check bounds what is
   retained, not the allocation that produced it.
6. **Text cap** (`maxTextChars`) — bounds text-layer expansion from a small
   compressed PDF; checked incrementally per item and per `\n\n` page
   separator before the combined string is built, alongside incremental UTF-8
   `maxOutputBytes` checks.

A pathological _compressed_ bomb inside a file under the byte cap is the
residual risk no in-memory JS parser fully removes; the caps shrink it to
"bounded by the cap × parser expansion", and `pnpm audit`-clean pdf-lib /
pdfjs-dist have no known parser-memory CVEs.

## Engine

pdf-lib 1.17.1 (MIT, © Andrew Dillon), fully inlined. Chosen over mupdf (AGPL —
hard-prohibited by this repo's license policy, plus multi-MB WASM) and
pdfjs-dist for writing (a renderer: no merge, no writing; ~37 MB unpacked).
Full evaluation in `docs/DEPENDENCY-AUDIT.md` §1; bundled-component
attributions in [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).

`@leviro/toolkit-image` (workspace, MIT) supplies the pure-JS image geometry,
bounds-checked EXIF parsing, and lossless JPEG metadata stripping used by
`jpegForPdf` / `rasterWithinBudget` / `imagesToPdf`. Optional `pdfjs-dist`
(Apache-2.0) powers only `/browser-render` and `/text-extract`; optional
`sharp` (Apache-2.0, with LGPL-3.0 libvips binaries) is never installed or
bundled by this package.

Bundle, measured by size-limit:

| Entry             | Size (gzip) | Budget |
| ----------------- | ----------- | ------ |
| root entry        | 188.9 kB    | 190 kB |
| `/browser-render` | 4.91 kB     | 8 kB   |
| `/text-extract`   | 4.07 kB     | 8 kB   |
| `/manifest`       | 1.35 kB     | 4 kB   |

`/browser-render`, `/text-extract`, and `/manifest` bundle no pdf-lib
(pdfjs-dist stays external). The root budget was 185 kB in 0.1.0 (measured
179 kB); it is raised to 190 kB in 0.2.0 because the approved root features
(image normalization + PDF assembly) genuinely add code plus the required
`@leviro/toolkit-image` dependency (~9.9 kB gzip total). That is the honest
cost of a real PDF engine plus image assembly in a dependency-free tarball;
there is no root subpath split because every root operation needs the engine.

## Platform support

- **Node.js ≥ 20** (ESM and CJS, verified from the packed tarball),
  including the esbuild-CJS bundle path. Node 20 is also exercised for the
  pdfjs-dist subpaths via loader shims for `Promise.withResolvers` and
  `ArrayBuffer.prototype.transferToFixedLength`.
- **Browsers** (verified in headless Chromium: Blob inputs, data-URL
  fixtures, full pipeline). `/browser-render` is designed for browsers and
  workers with caller-injected canvas; the root entry stays DOM-free.
- **Docker / Linux containers**: verified in CI (`scripts/docker-verify.mjs`).
- **Node SEA**: feasibility harness in `scripts/sea-verify.mjs` — the
  esbuild-CJS bundle runs under a real Node single-executable application;
  SEA's ESM support is experimental, so SEA consumers should use the CJS
  entry.
- **Android (React Native / Capacitor / WebView)**: **unverified.** No
  device evidence exists yet; pdf-lib is pure JS and expected to work, but
  this package makes no claim until a real device run is recorded.
