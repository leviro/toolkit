---
"@leviro/toolkit-pdf": minor
---

Add `splitPdfMany(input, { ranges, tolerant?, limits?, signal?, timeoutMs?, onProgress? })` to parse a source PDF once and emit one PDF per range group, sharing `splitPdf`'s validation, per-output and cumulative page/byte limits, and `ToolkitError` codes.
