# @leviro/toolkit-pdf

Zero-UI PDF toolkit: **merge, split, organize, inspect**, and validated
**page-range parsing** — one consistent binary contract for Browser and
Node.js. Engine: [pdf-lib](https://github.com/Hopding/pdf-lib), fully
inlined. No native dependencies, no remote services, works offline — in a
worker, a script, or a bundle.

```sh
npm install @leviro/toolkit-pdf
```

```ts
import { mergePdf, splitPdf, organizePdf, inspectPdf, parsePageRanges } from '@leviro/toolkit-pdf';

// Every input: Uint8Array | ArrayBuffer | ArrayBufferView | Blob.
// Every output: Uint8Array.

const merged = await mergePdf([pdfA, pdfB]); // input order, all pages
const part = await splitPdf(pdf, { ranges: '1-3,7' }); // one document
const parts = await splitPdf(pdf, { chunkPages: 10 }); // Uint8Array[]
const organized = await organizePdf(pdf, {
  order: [2, 0, 1, 1], // 0-based source pages: reorder, drop, duplicate
  rotations: { 0: 90 }, // extra degrees per SOURCE page
});
const info = await inspectPdf(pdf);
// → { byteSize, version: '1.7', encrypted, pageCount, pages: [{index,width,height,rotation}], metadata }

parsePageRanges('1-3,5', { pageCount: 10 }); // [0, 1, 2, 4] — strict by default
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
- **`{ strict: false }`:** Toolbay byte-parity — silently skips invalid
  chunks, accepts prefix numbers (`"3abc"` → 3), truncates mid-range at
  `maxIndices` (and may return `maxIndices + 1` entries, a Toolbay quirk
  reproduced deliberately and pinned by tests). Use it when migrating a
  caller that used Toolbay's server parser; prefer strict for new code.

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
  `tolerant: true` switches to Toolbay semantics. An empty selection is
  `INVALID_INPUT`. The output page count is hard-capped at `maxPages`
  **regardless of mode** — including tolerant mode, whose Toolbay-parity
  truncation quirk can return one index past a cap (a parsing curiosity of
  `parsePageRanges`, never a budget exemption).
- `{ chunkPages: n }` → **`Uint8Array[]`** of at most `n` pages each, in
  page order (Toolbay's "burst" mode without the ZIP wrapper — zip it
  yourself if you need one). Output is bounded on **both** axes:
  `maxOutputBytes` is the per-part cap, and `maxTotalOutputBytes` (default
  400 MB = 2× the per-part budget) is the **cumulative** cap — after each
  part is serialized, the running sum is enforced _before the part is
  retained_. **Honest caveat:** serialization is atomic and cannot be
  interrupted, so the cumulative check runs after a part's bytes exist;
  the transient memory bound is `maxTotalOutputBytes` + one in-flight part
  (≤ `maxOutputBytes`), not the budget alone.

### `organizePdf(input, plan, options?)`

`plan.order` is the output sequence of 0-based source page indices —
reorder, drop (omit), duplicate (repeat). `plan.rotations` maps a source
page to extra degrees, composed on its stored rotation
(`(existing + delta)` normalized to 0..359 — correct for any delta, where
Toolbay's `(a + d + 360) % 360` only worked in `[-360, 360)`). Out-of-range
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

### Limits (all overridable per call; every limit must be a positive safe integer)

| Limit                 | Default | Enforced                                                                                         |
| --------------------- | ------- | ------------------------------------------------------------------------------------------------ |
| `maxFileBytes`        | 60 MB   | **before parsing**, per input (matches Toolbay's upload config)                                  |
| `maxTotalBytes`       | 100 MB  | **before parsing**, cumulative across merge inputs                                               |
| `maxFiles`            | 300     | merge input count                                                                                |
| `maxPages`            | 10,000  | per document and merge output — checked **before any copying**                                   |
| `maxOutputBytes`      | 200 MB  | after `save()`, per part in a chunked split (see honesty notes)                                  |
| `maxTotalOutputBytes` | 400 MB  | cumulative chunked-split output, checked after each part is serialized and before it is retained |

Defaults mirror Leviro Toolbay's `pdf-toolkit-merge` upload configuration,
so a document Toolbay's server would refuse is refused here too — with a
typed `ToolkitError` instead of an HTTP 413.

### Errors

One error class, `ToolkitError`, stable codes across the toolkit:
`INVALID_INPUT`, `MALFORMED_INPUT` (not a PDF / unparseable / truncated /
bad range spec), `ENCRYPTED_INPUT`, `LIMIT_EXCEEDED`, `ABORTED`, `TIMEOUT`.
The engine's own failure is attached as `cause`.

### Progress and cancellation — what is and is not honest

Every operation accepts `signal`, `timeoutMs`, and `onProgress`:

- Progress events follow the core contract (`validate → decode → process →
  encode → complete`) with `completed`/`total`/`ratio` where the work is
  countable. A merge reports one `process` event **per copied page**; a
  chunked split, one per part. Ratios are derived from real counts, never
  estimated.
- Cancellation is checked **before and after every atomic operation**
  (parse and save) and between pages — the units of work a PDF operation
  actually has. An abort mid-merge throws `ABORTED` and returns nothing
  partial; an abort during a save still ends in `ABORTED`/`TIMEOUT` rather
  than handing back a document the caller already cancelled. A `timeoutMs`
  that fires mid-copy throws `TIMEOUT`.
- **Not** honest, stated plainly: a timeout cannot interrupt pdf-lib's
  synchronous parse of a single document (no Web-standards runtime can);
  cancellation lands at the next page boundary, so one huge document is
  atomic. The byte caps are what keep that atomic step bounded.

## Limits and honesty (memory)

pdf-lib parses the whole document in memory; there is no streaming mode.
The toolkit's bounds:

1. **Input byte caps before parsing** — the primary allocation bound. A
   document that fits under the cap cannot allocate beyond what the parser
   does with those bytes plus its object graph.
2. **Page budget before copying** — merges never materialise more than
   `maxPages`.
3. **Output cap after save** — bounds what is returned, not what was
   transiently allocated. Documented, not pretended away.
4. **Cumulative chunk cap** (`maxTotalOutputBytes`) — enforced after each
   part's serialization and before retention. Because serialization is
   atomic, the transient peak is the cumulative budget **plus one
   in-flight part** (≤ `maxOutputBytes`); the check bounds what is
   retained, not the allocation that produced it.

A pathological _compressed_ bomb inside a file under the byte cap is the
residual risk no in-memory JS parser fully removes; the caps shrink it to
"bounded by the cap × parser expansion", and `pnpm audit`-clean pdf-lib
has no known parser-memory CVEs.

## Engine

pdf-lib 1.17.1 (MIT, © Andrew Dillon) — the same engine **and version**
Leviro Toolbay already ships in its web app, so behaviour matches Toolbay
by construction. Chosen over mupdf (AGPL — hard-prohibited by this repo's
license policy, plus multi-MB WASM) and pdfjs-dist (a renderer: no merge,
no writing; 37 MB unpacked). Full evaluation in
`docs/DEPENDENCY-AUDIT.md` §1; bundled-component attributions in
[THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).

Bundle: **179 kB gzipped** (pdf-lib + closure inlined, measured by
size-limit). That is the honest cost of a real PDF engine in a dependency-
free tarball; there is no subpath split because every operation needs the
engine.

## Platform support

- **Node.js ≥ 20** (ESM and CJS, verified from the packed tarball),
  including the esbuild-CJS bundle path.
- **Browsers** (verified in headless Chromium: Blob inputs, data-URL
  fixtures, full pipeline).
- **Docker / Linux containers**: verified in CI (`scripts/docker-verify.mjs`).
- **Node SEA**: feasibility harness in `scripts/sea-verify.mjs` — the
  esbuild-CJS bundle runs under a real Node single-executable application;
  SEA's ESM support is experimental, so SEA consumers should use the CJS
  entry.
- **Android (React Native / Capacitor / WebView)**: **unverified.** No
  device evidence exists yet; pdf-lib is pure JS and expected to work, but
  this package makes no claim until a real device run is recorded.
