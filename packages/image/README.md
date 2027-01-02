# @leviro/toolkit-image

Zero-UI image toolkit: bounds-hardened EXIF/GPS parsing, lossless JPEG metadata stripping, social upload presets, resize/crop/transform geometry, and image⇄data-URI conversion. Pure root entry; opt-in `/browser` (Canvas2D) and `/node-sharp` (optional peer) adapters.

> **Privacy warning (GPS):** photos embedded with `parseExif` can carry precise GPS coordinates, camera serials and timestamps. `stripJpegMetadata` exists to remove them **before sharing**, and it fails closed — it never returns unstripped bytes. If your flow shares user photos, strip first, and treat any parse failure as "do not ship the original".

```sh
npm install @leviro/toolkit-image
# optional, only for the /node-sharp subpath:
npm install sharp
```

- **Runtimes:** Node.js ≥ 20 (ESM + CJS), browsers, workers, edge.
- **Dependencies:** `@leviro/toolkit-core` only. `sharp` is an optional peer for `/node-sharp`; nothing else is ever loaded.
- **License:** MIT.

## Subpath map

| Subpath                            | Contents                                      | Needs                                        |
| ---------------------------------- | --------------------------------------------- | -------------------------------------------- |
| `@leviro/toolkit-image`            | EXIF, JPEG strip, geometry, presets, data-URI | nothing                                      |
| `@leviro/toolkit-image/browser`    | Canvas2D resize/compress/convert/strip        | a browser/worker (or inject `options.dom`)   |
| `@leviro/toolkit-image/node-sharp` | bounded native decode/transform               | `sharp` (typed `ENGINE_MISSING` when absent) |
| `@leviro/toolkit-image/manifest`   | `IMAGE_TOOL_DESCRIPTORS: ToolDescriptor[]`    | nothing                                      |

## Root entry

### `inspectImage(bytes, options?)` → `ImageInfo`

Pure, synchronous container inspection for PNG, JPEG, GIF, and WebP bytes —
no FFmpeg, no Canvas, no `sharp`. Returns format, MIME, dimensions, EXIF
orientation (JPEG APP1, PNG `eXIf`, WebP `EXIF`), alpha flag, and for animated
GIF and WebP containers: `animated`, `frameCount`, `durationMs`, `loopCount`,
and per-frame `frames` (`x`, `y`, `width`, `height`, `durationMs`, plus WebP
ANMF `blend` and `dispose`).

```ts
import { inspectImage, inspectImageDimensions, readExifOrientation } from '@leviro/toolkit-image';

const info = inspectImage(webpBytes);
// { format: 'webp', mime: 'image/webp', width: 512, height: 512, alpha: true,
//   animated: true, frameCount: 15, durationMs: 1000, loopCount: 0, frames: [...] }

// Fast header-only helpers (work on leading head slices, MIME auto-sniffed when omitted):
const size = inspectImageDimensions(headBytes); // { width, height } + pixel-budget check
const orientation = readExifOrientation(headBytes); // 1..8 | undefined
```

Budgets: `maxBytes` (25 MB), `maxPixels` (40 MP), `maxFrames` (10,000),
`maxChunks` (`max(10_032, maxFrames + 32)`), `maxFrameParts` (8). Excess
chunks/frames/sub-chunks throw `LIMIT_EXCEEDED`; pixel bombs throw
`PIXEL_LIMIT_EXCEEDED`; broken containers throw `MALFORMED_INPUT`.

### `parseExif(input, options?)` → `ExifResult`

Bounds-hardened EXIF/GPS reader for JPEG APP1. Every DataView read is
range-checked (a crafted APP1 is `MALFORMED_INPUT`, never a raw `RangeError`),
IFD entry counts are capped at the TIFF maximum of 256, sub-IFD pointers are
cycle-guarded, and overflow values are validated against the buffer before
they are read.

```ts
const exif = await parseExif(fileBytes);
exif.hasExif; // false is a clean result, not an error
exif.gps; // { lat, lng, latRef, lngRef } | null — decimal degrees, S/W negative
```

A valid JPEG without Exif parses to `hasExif: false`. A non-JPEG is
`UNSUPPORTED_FORMAT`. Budgets: `options.maxBytes` (default 25 MB), invalid
overrides are `INVALID_INPUT` — never "limit disabled".

### `stripJpegMetadata(input, options?)` / `jpegForPdf(input, options?)`

Lossless metadata stripping: the entropy-coded scan is kept **byte-identical**
(the stuffed `FF 00` pairs included), Exif/APP/COM segments are dropped, and a
JFIF header with an embedded thumbnail is truncated to its basic 12-byte form.

**Fails closed** (the deliberate difference from the original, which
returned `null` and callers sometimes shipped the original anyway):

- rotated Exif orientation → `UNSUPPORTED_FORMAT` (keeping the tag keeps the
  Exif; dropping it rotates the photo — refuse both),
- ICC (APP2) / Adobe (APP14) segments → `UNSUPPORTED_FORMAT` (dropping shifts
  colours),
- CMYK/12-bit/unusual SOF → `UNSUPPORTED_FORMAT`,
- corrupt/truncated streams → `MALFORMED_INPUT`.

Re-encode via `/browser` when a lossless strip is impossible.
`jpegForPdf` contract: stripped bytes, or `null` meaning
"the ORIGINAL must not be embedded — use your fallback".

### Geometry (pure math, no adapters)

```ts
computeResize({ width: 100, height: 50 }, { width: 50 }); // fit → { 50, 25 }
computeResize(source, { width: 200, height: 10, mode: 'cover' }); // scale = max
fitCropToRatio({ width: 100, height: 100 }, 16 / 9); // centred
computeCrop(source, rect, { width: 1080 }); // validated rect → output size
planTransform({ width: 100, height: 50 }, { rotate: 90 }); // { 50, 100 }
```

Every produced size is checked against a pixel ceiling
(`PIXEL_LIMIT_EXCEEDED`, default 40 MP) **before any adapter allocates**.
Dimensions must be positive safe integers (`INVALID_INPUT` otherwise); crop
rectangles are source-coordinate and may be fractional (they round at the
output).

### Presets

```ts
import { SOCIAL_PRESETS, findSocialPreset, presetRatio } from '@leviro/toolkit-image';
findSocialPreset('ig-square'); // { key, label, width: 1080, height: 1080 }
```

Pixel dimensions platforms publish as recommended uploads — deliberately a
short list (they rot), labels untranslated in both locales.

### Data URIs

```ts
const uri = await imageToDataUri(pngBytes); // MIME sniffed from magic bytes
const { bytes, mime } = dataUriToBytes(uri); // strict: scheme, ;base64,, image/* MIME,
```

Decoding is strict on purpose: no whitespace, no URL-safe alphabet, correct
padding, length a multiple of 4 — anything else is `MALFORMED_INPUT`. The URI
length is capped **before** `atob` runs, and `options.expectedMime` opts into
an exact-MIME check (`UNSUPPORTED_FORMAT` on mismatch).

## `/browser` — Canvas2D adapter

`resizeImage`, `compressImage`, `convertImage`, `stripImageMetadata`. Everything
DOM-shaped is reached through an injectable `options.dom` (tests, exotic hosts)
and defaults to `globalThis`; a genuinely Canvas-less runtime is a typed
`RUNTIME_UNSUPPORTED`, not an import crash.

- **Resource protection:** pre-decode header inspection (PNG IHDR, JPEG SOF,
  GIF header, WebP VP8/VP8L/VP8X) rejects malformed headers (`MALFORMED_INPUT`)
  and oversized dimensions (`PIXEL_LIMIT_EXCEEDED`, default 40 MP) before
  `createImageBitmap` is called; post-decode validation also verifies decoded
  bitmap dimensions and ceiling before any canvas exists. Decoded bitmaps are
  closed via `bitmap.close()` in `try/finally` across all outcomes.
- **Output & MIME guards:** `options.maxOutputBytes` (default 25 MB, positive
  safe integer) is checked against `blob.size` before allocating the output
  `ArrayBuffer` and re-checked after reading (`LIMIT_EXCEEDED`). Actual encoded
  `blob.type` is verified against the requested format — silent browser
  fallback to another format (e.g. WebP → PNG) fails with `UNSUPPORTED_FORMAT`,
  and unlabeled or mismatched bytes fail with `PROCESSING_FAILED`.
- `compressImage` reports `{ bytes, originalBytes, ratio }` — a re-encode can
  legitimately GROW a file (PNG→PNG, high-quality JPEG); the ratio is the
  truth, not a bug to hide.
- `resizeImage` supports `'fit'` (contain), `'cover'` (centred crop to fill
  target without stretching), and `'exact'` (stretch), plus `rotate`/`flipH`/`flipV`.
- JPEG output gets a matte fill (`options.background`, default white) so
  transparency never turns black; PNG and WebP preserve alpha transparency.
- `stripImageMetadata` re-encodes: lossy, but works for every decodable format
  and always succeeds — the route for rotated-Exif/ICC JPEGs the lossless
  strip refuses.

## `/node-sharp` — bounded native decode (optional `sharp` peer)

Every decode goes through `openImage` with pre-decode header inspection for
PNG/JPEG/GIF/WebP, `limitInputPixels` (default 40 MP), `limitOutputPixels`
(default `limitInputPixels`), `maxOutputBytes` (default 25 MB), and
`failOn: 'error'` — a 40 KB PNG can declare 30,000×30,000 pixels, so the byte
cap alone measures the wrong thing. One-shot helpers (`readImageMetadata`,
`hasTransparency`, `transformImage`) dispose the underlying handle via
`image.close()` in `finally`.

```ts
import { readImageMetadata, transformImage } from '@leviro/toolkit-image/node-sharp';
const meta = await readImageMetadata(bytes); // PIXEL_LIMIT_EXCEEDED on a bomb
const webp = await transformImage(bytes, { format: 'webp', width: 1080, quality: 80 });
```

- `sharp` loads lazily; absent (or unloadable) it is a typed `ENGINE_MISSING`
  at call time, never a crash at import. Inject `options.loadEngine` to test
  or to run behind a custom bundler.
- No sharp class ever appears in a public type — the surface is plain data.
- `withImageTimeout` frees the CALLER on a deadline (libvips threads cannot be
  cancelled — honesty note inherited from the original); the rejection is a
  typed `TIMEOUT`.
- Sharp reports its pixel ceiling by message only; that detection is kept
  verbatim and maps to `PIXEL_LIMIT_EXCEEDED`.

## `/manifest`

```ts
import { IMAGE_TOOL_DESCRIPTORS } from '@leviro/toolkit-image/manifest';
// ToolDescriptor[] — ids, runtimes, purity, default limits. Static data.
```
