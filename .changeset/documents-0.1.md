---
'@leviro/toolkit-documents': minor
---

New package `@leviro/toolkit-documents` 0.1.0: safe XLSX parsing
(central-directory bomb/Zip-Slip guards before any inflation, Toolbay
`cellToString` value semantics incl. formula cached results and
date-serial conversion), typed XLSX generation over fflate with default
formula neutralisation (the fflate + minimal-OOXML path the plan approved in
place of exceljs, whose transitive unzipper carries a Zip Slip advisory),
and Unicode/Arabic-capable PDF text generation (generatePdfText) with
CALLER-PROVIDED TTF font bytes — Helvetica for WinAnsi-only documents
(Toolbay parity), typed ENGINE_MISSING instead of "?" degradation for
Unicode content without fonts, logical-order drawing (fontkit shaping, no
hand-rolled bidi). No font assets ship with the package. Subpaths:
`/xlsx`, `/pdf-text`, `/manifest`.