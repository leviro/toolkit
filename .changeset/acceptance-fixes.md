---
'@leviro/toolkit-text': patch
'@leviro/toolkit-core': patch
---

Acceptance fixes. Text: the code-placeholder expansion budget now counts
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