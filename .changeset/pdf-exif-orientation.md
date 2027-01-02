---
"@leviro/toolkit-pdf": minor
---

Apply EXIF orientations 2..8 in `imagesToPdf` via PDF page transformation matrices instead of requiring a raster engine: compliant JPEGs within budget are losslessly metadata-stripped and embedded without decoding or re-encoding across all 8 orientations (including mirrored), and `'fit'` / `'a4'` / `'a4-landscape'` sizing uses displayed dimensions (swapped for 5..8). CMYK, ICC/Adobe, oversized, and non-JPEG/PNG inputs keep their engine requirement.
