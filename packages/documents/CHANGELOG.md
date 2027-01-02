# @leviro/toolkit-documents

## 0.2.2

### Patch Changes

- Updated dependencies [ad9144b]
  - @leviro/toolkit-core@0.3.0

## 0.2.1

### Patch Changes

- 9c5340d: Add the repository link and public access settings that npm needs to publish with provenance.
- Updated dependencies [9c5340d]
  - @leviro/toolkit-core@0.2.1

## 0.2.0

### Minor Changes

- 6b347ad: New package `@leviro/toolkit-documents` 0.1.0: safe XLSX parsing
  (central-directory bomb/Zip-Slip guards before any inflation,
  `cellToString` value semantics incl. formula cached results and
  date-serial conversion), typed XLSX generation over fflate with default
  formula neutralisation (the fflate + minimal-OOXML path chosen in
  place of exceljs, whose transitive unzipper carries a Zip Slip advisory),
  and Unicode/Arabic-capable PDF text generation (generatePdfText) with
  CALLER-PROVIDED TTF font bytes — Helvetica for WinAnsi-only documents
  (), typed ENGINE_MISSING instead of "?" degradation for
  Unicode content without fonts, logical-order drawing (fontkit shaping, no
  hand-rolled bidi). No font assets ship with the package. Subpaths:
  `/xlsx`, `/pdf-text`, `/manifest`.

### Patch Changes

- Updated dependencies [42b1901]
- Updated dependencies [d7be141]
- Updated dependencies [76d985d]
- Updated dependencies [2e91cfb]
  - @leviro/toolkit-core@0.2.0
