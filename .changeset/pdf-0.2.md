---
'@leviro/toolkit-pdf': minor
---

0.2.0 — bounded image-to-PDF assembly on the root entry (`jpegForPdf`, `rasterWithinBudget`, `imagesToPdf`, `inspectImageHeader`, `planRasterWithinBudget` with pixel/output limits checked before allocation), opt-in `/browser-render` (PDF→PNG pages with caller-injected canvas and cancellation) and `/text-extract` subpaths on the optional Apache-2.0 `pdfjs-dist` peer (lazy-loaded, never bundled, typed `ENGINE_MISSING` when absent), plus `/manifest` with 12 descriptors. Adds `@leviro/toolkit-image` as a workspace runtime dependency; root size budget raised 185 → 190 kB for the added image/assembly code.
