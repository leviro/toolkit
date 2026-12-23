---
'@leviro/toolkit-data': patch
---

Acceptance pass (limits). CSV: `maxNodes` is now charged against the
ACTUAL expanded records — every record materialises one entry per header
column (missing trailing cells become `''`), so charging the raw row length
let tables of short rows slip past the budget (a 300-row table of single
cells under a 100-column header expands to 30,100 cells while the raw
charge counted 301). XML: the node budget is now charged on EVERY parse —
previously the budget walk was skipped entirely for documents without
entities, so `maxNodes` did not bind for plain large documents. Entity
resolution behavior is unchanged; both fixes are pinned by regression tests.