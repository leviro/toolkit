---
'@leviro/toolkit-text': patch
'@leviro/toolkit-core': patch
---

Residual hardening (second pass). Text: the line-anchored Markdown rules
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