# @leviro/toolkit-documents

Office-document toolkit for Browser + Node: **safe XLSX parsing**, **typed
XLSX generation** with formula neutralisation, and **Unicode/Arabic-capable
PDF text generation** with caller-provided fonts. Pure functions, one binary
contract (`Uint8Array` in, `Uint8Array` out), typed `ToolkitError`s,
resource budgets on every entry point.

Part of the [Leviro Toolkit](../../README.md).

## Install

```sh
npm install @leviro/toolkit-documents
```

## Subpaths

```ts
// Everything:
import { parseXlsx, buildXlsx, generatePdfText } from '@leviro/toolkit-documents';

// Only the spreadsheet half (fflate closure, no pdf-lib):
import { parseXlsx } from '@leviro/toolkit-documents/xlsx';

// Only the PDF half (pdf-lib + fontkit closure, no fflate):
import { generatePdfText } from '@leviro/toolkit-documents/pdf-text';

// Static catalog metadata for tool registries (zero runtime cost):
import { manifest } from '@leviro/toolkit-documents/manifest';
```

## parseXlsx — bomb-guarded spreadsheet reading

```ts
import { parseXlsx } from '@leviro/toolkit-documents/xlsx';

const { columns, rows, sheetNames } = await parseXlsx(fileBytes);
// columns: string[]                — first-row header names
// rows:    Record<string, string>[] — data rows keyed by header ('' for gaps)
```

Defence order: byte cap → `assertOfficeArchive` (ZIP central directory:
bomb ratio, entry caps, Zip Slip paths, ZIP64 — nothing is inflated until the
directory passes) → selective streaming inflation of only the required XML
parts (actual inflated bytes and ratio enforced during extraction) →
row/column/materialised-cell/text budgets charged while building.

Residual synchronous-allocation limitation: `parseXlsx` and `buildXlsx` operate
synchronously on in-memory `Uint8Array` buffers (`<= maxFileBytes` /
`<= maxUncompressedBytes`), and a single `fflate.Inflate` slice push can
briefly expand up to DEFLATE's per-slice buffer before the chunk limit fires.

Value semantics: shared/inline strings, formula **cached
results**, booleans, numbers, and date-formatted cells as `YYYY-MM-DD`
(time-of-day discarded). Date detection reads `styles.xml` number formats.

Honest scope: first worksheet by default (`{ sheet: 1 | 'Name' }` selects
another); values only — no styles, charts, or merged-cell expansion.
CSV is **not** re-implemented here: use `@leviro/toolkit-data`'s
`parseCsv`/`serializeCsv`.

## buildXlsx — typed generation with formula neutralisation

```ts
import { buildXlsx } from '@leviro/toolkit-documents/xlsx';

const bytes = buildXlsx(
  ['name', 'qty'],
  [
    ['أحمد', 42],
    ['Bob', 3.5],
  ],
  // { neutralizeFormulas: false }  // opt out (byte parity)
  // { sheetName: 'Report' }
);
```

Cells starting with `=`, `+`, `-`, `@`, tab or CR are prefixed with `'` by
default (the same OWASP injection guard as toolkit-data's CSV serializer).
Output is deterministic (fixed ZIP timestamps) and round-trips through
`parseXlsx`.

## generatePdfText — Unicode/Arabic PDFs, your fonts

```ts
import { generatePdfText } from '@leviro/toolkit-documents/pdf-text';

// WinAnsi-only text needs NO font bytes (Helvetica path):
await generatePdfText({ title: 'Invoice', blocks: 'Hello world.' });

// Arabic/Cyrillic/CJK requires caller-provided TTF bytes:
await generatePdfText({
  title: 'فاتورة',
  blocks: ['مرحبا بك. نص عربي مع أرقام 123.'],
  fonts: { regular: ttfBytes, bold: boldTtfBytes },
});
```

- **No font ships with this package.** The caller supplies font bytes,
  so no font obligations travel with the package. Pick any TTF with the glyphs you need (Tajawal, Noto Naskh
  Arabic, Amiri, …).
- Non-WinAnsi text without font bytes fails with `ENGINE_MISSING` — the
  toolkit never degrades text to `?` like a spent-quota renderer would.
- Word wrap by measured width, hard-split for over-long words at grapheme
  boundaries, logical line breaks and paragraph gaps preserved, automatic
  page breaks, A4/Letter.
- Text is drawn in **logical order per directional run**: the embedded font's
  OpenType shaping (via fontkit) lays Arabic out right-to-left while keeping
  inline Latin and numeric runs left-to-right. Hand-rolled reshaping would
  double-shape.
- Known limit: inline directional run reordering handles common Arabic +
  Latin/numeric mixing, but explicit Unicode bidi isolates/embeddings,
  bracket mirroring, and right-aligned RTL paragraph layout are not
  implemented. `maxOutputBytes` is enforced after `pdf.save()`, which
  serializes the PDF document atomically in memory.

## Limits

Every limit is a positive safe integer (junk → `INVALID_INPUT`):
`maxFileBytes` (60 MB), `maxRows` (100k), `maxColumns` (1k), `maxCells`
(5M), `maxOutputCells` (500k), `maxOutputBytes` (100 MB), `maxOutputPages`
(10k), `maxCellChars` (100k), `maxSharedStrings` (1M),
`maxSharedStringChars` (20M), `maxUncompressedBytes` (200 MB),
`maxTextChars` (2M), `maxTextBlocks` (10k).
Override per call: `{ limits: { maxRows: 500 } }`.

## Errors

All failures are `ToolkitError` with stable codes: `INVALID_INPUT`,
`UNSUPPORTED_FORMAT`, `MALFORMED_INPUT`, `LIMIT_EXCEEDED`, `ARCHIVE_BOMB`,
`ENGINE_MISSING`, `ABORTED`, `TIMEOUT`, `PROCESSING_FAILED`. Raw
`RangeError`/`TypeError` never escape a public API.

## Limitations (stated, not hidden)

- XLSX: values only; date detection covers built-in + custom date formats;
  no style/chart/merge support; one generated worksheet per call.
- PDF: verification is structural (embedded-font part present, document
  re-parses) — the toolkit ships no rasteriser for ink counting; ink
  verification belongs to consumers with one.
- Android: unverified until real-device evidence exists.
