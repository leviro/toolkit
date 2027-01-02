# @leviro/toolkit-data

## 0.2.3

### Patch Changes

- Updated dependencies [ad9144b]
  - @leviro/toolkit-core@0.3.0

## 0.2.2

### Patch Changes

- dd55e49: Fix four bugs across text and data utilities:
  - `@leviro/toolkit-text`: check `tr.childNodes` in `htmlToMarkdown` GFM `isHeadingRow` so `<th>` heading rows inside `<tbody>` or directly under `<table>` convert to Markdown pipe tables.
  - `@leviro/toolkit-text`: treat the Arabic question mark (`؟`) as a sentence terminator in `countTextStats`.
  - `@leviro/toolkit-text`: unwrap `<http(s):...>` and `<mailto:...>` autolinks linearly before HTML tag stripping in `markdownToWhatsapp` while keeping inline code spans and fenced code blocks byte-identical.
  - `@leviro/toolkit-data`: deduplicate identical object shapes across keys in `jsonToTypeScript`.

## 0.2.1

### Patch Changes

- 9c5340d: Add the repository link and public access settings that npm needs to publish with provenance.
- Updated dependencies [9c5340d]
  - @leviro/toolkit-core@0.2.1

## 0.2.0

### Minor Changes

- 8bd46e8: Initial `@leviro/toolkit-data`: JSON formatting/validation (`formatJson`, `validateJson`), TypeScript interface generation (`jsonToTypeScript`, output budget charged during generation), hand-rolled CSV parse/serialize with spreadsheet formula-injection guard covering cells AND headers (BOM strip, bare-CR quoting, header escaping, delimiter-aware quoting, incremental record/column/cell budgets, and per-cell output charging as toolkit fixes), YAML with js-yaml-4.x resolution parity on js-yaml 5.6.1 plus an alias-expansion node budget, XML on fast-xml-parser 5.12.1 with bounded DTD entity expansion (linear DOCTYPE scanner, bounded reference scan, own-property-safe entity lookup, node + expansion budgets, cycle detection), and `convertData` across all 12 JSON/YAML/CSV/XML pairs. Subpath entries `/json`, `/csv`, `/yaml`, `/xml` keep the parser closures out of narrow bundles; node10 classic resolution supported via physical shims. Uniform resource limits (input/output/depth/records/columns/nodes/entities). Dependencies and licenses verified per `docs/DEPENDENCY-AUDIT.md` (js-yaml MIT, fast-xml-parser closure MIT, argparse PSF-2.0, `@nodable/entities` MIT verified against upstream tag v3.1.0); the published tarball carries its own `THIRD_PARTY_NOTICES.md` with exact per-dependency attributions, asserted by `pnpm test:compliance`.

### Patch Changes

- 6954ce1: Acceptance pass (limits). CSV: `maxNodes` is now charged against the
  ACTUAL expanded records — every record materialises one entry per header
  column (missing trailing cells become `''`), so charging the raw row length
  let tables of short rows slip past the budget (a 300-row table of single
  cells under a 100-column header expands to 30,100 cells while the raw
  charge counted 301). XML: the node budget is now charged on EVERY parse —
  previously the budget walk was skipped entirely for documents without
  entities, so `maxNodes` did not bind for plain large documents. Entity
  resolution behavior is unchanged; both fixes are pinned by regression tests.
- Updated dependencies [42b1901]
- Updated dependencies [d7be141]
- Updated dependencies [76d985d]
- Updated dependencies [2e91cfb]
  - @leviro/toolkit-core@0.2.0
