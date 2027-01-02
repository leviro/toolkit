---
"@leviro/toolkit-pdf": minor
---

`imagesToPdf` accepts rotated JPEGs without a raster engine, and takes two options: `autoOrient` (follow the EXIF orientation, off by default) and `rotate` (turn every image by a multiple of 90). Both are page transforms, so nothing is re-encoded. CMYK, ICC/Adobe, oversized and non-JPEG/PNG inputs still need an engine.
