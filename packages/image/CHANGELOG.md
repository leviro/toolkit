# @leviro/toolkit-image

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

- 297d74c: 0.1.0 — first release. Pure root entry (zero-dependency beyond
  `@leviro/toolkit-core`, 5.83 kB gzip): bounds-hardened `parseExif` (every read
  range-checked, 256-entry IFD cap, cycle-guarded sub-IFD pointers, validated
  overflow offsets — GPS included),
  lossless `stripJpegMetadata` that FAILS CLOSED (rotated Exif / ICC / unusual
  SOF are refused, never silently kept or dropped; scan data byte-identical),
  `jpegForPdf` with a null-means-fallback contract, social upload presets,
  pure geometry (`computeResize`/`computeCrop`/`fitCropToRatio`/`planTransform`,
  pixel-ceiling checked before allocation), and strict image⇄data-URI conversion
  (capped before `atob`). Opt-in subpaths: `/browser` (Canvas2D resize/compress/
  convert/strip with an injectable DOM and a pixel-bomb guard) and `/node-sharp`
  (bounded sharp decode, optional peer, typed `ENGINE_MISSING`, no sharp types in
  the public surface). `/manifest` carries the ToolDescriptor[] catalog.

### Patch Changes

- Updated dependencies [42b1901]
- Updated dependencies [d7be141]
- Updated dependencies [76d985d]
- Updated dependencies [2e91cfb]
  - @leviro/toolkit-core@0.2.0
