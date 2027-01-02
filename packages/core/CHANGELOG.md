# @leviro/toolkit-core

## 0.3.0

### Minor Changes

- ad9144b: Add browser-safe, zero-dependency `createStoreZip` store-only ZIP writer (method 0, UTF-8 names, pure-TS CRC-32, leaf sanitization and collision deduplication).

## 0.2.1

### Patch Changes

- 9c5340d: Add the repository link and public access settings that npm needs to publish with provenance.

## 0.2.0

### Minor Changes

- 76d985d: Initial release: zero-dependency contracts — ToolkitError + stable error codes, Uint8Array binary contract (toUint8Array), magic-byte sniffFormat, ZIP-bomb/Zip-Slip/ZIP64/office-polyglot guards (inspectZip, assertSafeArchive, assertOfficeArchive), sanitizeFilename, abort/timeout/progress contracts, ToolDescriptor types. Dual ESM+CJS, ≤5 kB gzip.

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
- d7be141: Hardening: createAbortContext cleanup now actually cancels the timeout timer (a cleaned context never aborts) and rejects invalid timeoutMs/maxBytes/archive limits with INVALID_INPUT instead of silently disabling them; throwIfAbortedWithContext maps the timeout's TimeoutError reason to TIMEOUT; inspectZip validates local file headers, central-directory bounds, EOCD directory size, and empty-directory placement, and exposes per-entry hasDataDescriptor; the metadata-vs-decompression trust model is documented.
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
