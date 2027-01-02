# @leviro/toolkit-pdf

## 0.3.3

### Patch Changes

- Updated dependencies [ad9144b]
  - @leviro/toolkit-core@0.3.0
  - @leviro/toolkit-image@0.2.2

## 0.3.2

### Patch Changes

- dd55e49: Isolate optional `sharp` from browser bundles:
  - `@leviro/toolkit-pdf`: route the default lazy sharp loader in `rasterWithinBudget`/`jpegForPdf` through a package-private `#sharp-engine` subpath import whose `browser` condition resolves to a stub throwing `ENGINE_MISSING`, so browser bundlers never pull `@leviro/toolkit-image/node-sharp` or `sharp` into `@leviro/toolkit-pdf` bundles while Node keeps automatic `sharp` resolution.

## 0.3.1

### Patch Changes

- 9c5340d: Add the repository link and public access settings that npm needs to publish with provenance.
- Updated dependencies [9c5340d]
  - @leviro/toolkit-core@0.2.1
  - @leviro/toolkit-image@0.2.1

## 0.3.0

### Minor Changes

- ce3266a: 0.2.0 — bounded image-to-PDF assembly on the root entry (`jpegForPdf`, `rasterWithinBudget`, `imagesToPdf`, `inspectImageHeader`, `planRasterWithinBudget` with pixel/output limits checked before allocation), opt-in `/browser-render` (PDF→PNG pages with caller-injected canvas and cancellation) and `/text-extract` subpaths on the optional Apache-2.0 `pdfjs-dist` peer (lazy-loaded, never bundled, typed `ENGINE_MISSING` when absent), plus `/manifest` with 12 descriptors. Adds `@leviro/toolkit-image` as a workspace runtime dependency; root size budget raised 185 → 190 kB for the added image/assembly code.
- bbaac1f: Initial `@leviro/toolkit-pdf`: `mergePdf` (input-order page contract), `splitPdf` (strict page-range extract + chunked burst), `organizePdf` (reorder/drop/duplicate + per-source-page rotation composed and normalized to 0..359), `inspectPdf` (geometry, version, metadata, honest encrypted verdict), and `parsePageRanges` with strict validation by default plus a `strict: false` byte-parity (reference-pinned) mode (silent-skip semantics and quirks pinned by tests). Engine: pdf-lib 1.17.1 (MIT), fully inlined (179 kB gzip), no native dependencies, no remote services. Consistent `Uint8Array`-based binary contract (Browser + Node, verified from packed tarballs in ESM/CJS/esbuild-CJS bundles, headless Chromium, Node SEA feasibility harness, and a clean `node:24-slim` Docker container in CI). Explicit byte/page/output limits, enforced before parsing wherever technically feasible; typed `ToolkitError`s for malformed (`MALFORMED_INPUT`) and encrypted (`ENCRYPTED_INPUT`) inputs — encryption is detected on raw bytes because pdf-lib cannot parse encrypted PDFs at all. Honest per-page progress and between-page cancellation/timeout. Bundled-component attributions verified per `docs/DEPENDENCY-AUDIT.md` §1 and shipped in the tarball's `THIRD_PARTY_NOTICES.md` (asserted by `pnpm test:compliance`). Android support is explicitly unverified until device evidence exists.

### Patch Changes

- Updated dependencies [42b1901]
- Updated dependencies [d7be141]
- Updated dependencies [297d74c]
- Updated dependencies [76d985d]
- Updated dependencies [2e91cfb]
  - @leviro/toolkit-core@0.2.0
  - @leviro/toolkit-image@0.2.0
