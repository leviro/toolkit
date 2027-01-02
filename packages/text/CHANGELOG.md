# @leviro/toolkit-text

## 0.4.0

### Minor Changes

- ad9144b: Add web/HTML text decoding helpers (`decodeHtmlEntities`, `repairMojibake`, `decodeText`, `detectCharset`, `decodeBuffer`, `stripHtml`) and extend `decodeUnicodeEscapes` with `{ jsEscapes: true }` for JS/JSON escape decoding.

### Patch Changes

- Updated dependencies [ad9144b]
  - @leviro/toolkit-core@0.3.0

## 0.3.2

### Patch Changes

- dd55e49: Fix four bugs across text and data utilities:
  - `@leviro/toolkit-text`: check `tr.childNodes` in `htmlToMarkdown` GFM `isHeadingRow` so `<th>` heading rows inside `<tbody>` or directly under `<table>` convert to Markdown pipe tables.
  - `@leviro/toolkit-text`: treat the Arabic question mark (`؟`) as a sentence terminator in `countTextStats`.
  - `@leviro/toolkit-text`: unwrap `<http(s):...>` and `<mailto:...>` autolinks linearly before HTML tag stripping in `markdownToWhatsapp` while keeping inline code spans and fenced code blocks byte-identical.
  - `@leviro/toolkit-data`: deduplicate identical object shapes across keys in `jsonToTypeScript`.

## 0.3.1

### Patch Changes

- 9c5340d: Add the repository link and public access settings that npm needs to publish with provenance.
- Updated dependencies [9c5340d]
  - @leviro/toolkit-core@0.2.1

## 0.3.0

### Minor Changes

- 13b16de: 0.2.0 — fifteen new text operations on the root entry (all pure, all with positive-safe-integer limits and typed `ToolkitError` codes): `convertCase` (eight cases), `transformLines`, `francoToArabic`/`arabicToFranco`, `diffLines` (LCS with a documented per-side memory knob), `slugify` (no user regex, Arabic transliteration), literal-only `findReplace` (no ReDoS surface), `formatSql`/`minifySql`, `minifyCss`/`beautifyCss`, `morseEncode`/`morseDecode`, `buildSeoMetaTags` (with an HTML-escaping security fix over the original), `fancyText`, plus `normalizeForMatching`/`tokenize` completing the Arabic helper set. Two new subpaths carry the optional peer engines: `/markdown` (`markdownToHtml` on `marked`, safe-by-default escaping and link-scheme checks, `allowRawHtml` only with a caller sanitizer) and `/html-to-markdown` (`htmlToMarkdown` on `turndown` with ported GFM rules), plus `/manifest` with the `ToolDescriptor[]` catalog. The root entry stays zero-dependency; missing peers fail with typed `ENGINE_MISSING` at call time.
- fb5ff0e: Initial release: pure text toolkit — markdownToWhatsapp (with a fixed checked-task regex; linear scanners replace the four quadratic regexes; locale-neutral optional rowLabel; input and output budgets; sentinel sanitisation), removeTashkeel, normalizeArabic, normalizeDigits (Arabic-Indic + Extended), detectScript/arabicLetterRatio, countTextStats with reading-time estimate, and decodeUnicodeEscapes/countUnicodeEscapes/hasUnicodeEscapes for \uXXXX payloads. Locale-neutral, 5 MB default input budget, dual ESM+CJS, ~2 kB gzip. Inherited quirks documented in packages/text/QUIRKS.md.

### Patch Changes

- 42b1901: Acceptance fixes. Text: the code-placeholder expansion budget now counts
  the ACTUAL placeholder occurrences in the document after table conversion,
  not one entry per extracted code body. Table rendering repeats a cell's
  placeholder once per data row, and each occurrence restores to its body
  plus backticks — a header cell holding a 100 KB code block over 1000 rows
  expands to 100 MB, which the per-body count under-counted by the number of
  repeats. Core: inspectZip validates the bytes its central-directory walk
  actually consumes against the size the EOCD declares (they must be equal —
  a directory whose entries overflow it, or which declares padding no entry
  accounts for, is rejected), and a non-empty directory declaring zero size
  is rejected outright.
- 2e91cfb: Residual hardening (second pass). Text: the line-anchored Markdown rules
  (horizontal rules, headings, blockquotes, list markers, task checkboxes) and
  reference-definition stripping were quadratic on whitespace/newline-heavy
  input (60k blank lines: 11.4 s; 120k: 46.5 s — ×4 per doubling). All are now
  single-pass scanners over precomputed line indexes, verified byte-for-byte
  against the legacy regex pipeline on a whitespace-heavy corpus and 400 seeded
  random documents. Output budgets are enforced before the table render (per
  row, before the block is assembled) and before code-placeholder expansion
  allocates. Core: inspectZip validates the central directory against the EOCD
  position (a directory overlapping the EOCD is rejected), guards the empty-CD
  read against past-EOF offsets (raw DataView RangeError leakage), and
  `toUint8Array` now maps a TimeoutError abort reason to TIMEOUT like every
  other core API — the abort→error mapping is unified in one place.
- Updated dependencies [42b1901]
- Updated dependencies [d7be141]
- Updated dependencies [76d985d]
- Updated dependencies [2e91cfb]
  - @leviro/toolkit-core@0.2.0
