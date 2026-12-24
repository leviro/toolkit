# Leviro Toolkit

Zero-dependency-first TypeScript toolkit. Simple functions, web-standards binary contracts (`Uint8Array`), dual ESM+CJS builds, browser and Node.js compatibility, defense-by-default input limits.

**Status: Phase 1 (in progress).** Currently ships `@leviro/toolkit-core`, `@leviro/toolkit-text`, `@leviro/toolkit-data`, `@leviro/toolkit-pdf`, `@leviro/toolkit-documents`, `@leviro/toolkit-audio`, `@leviro/toolkit-video`, `@leviro/toolkit-utils`, and `@leviro/toolkit-image`.

## Packages

| Package                                             | Version | Deps                                                                      | Contents                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------------------------------------- | ------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`@leviro/toolkit-core`](./packages/core)           | 0.1.0   | **none**                                                                  | `ToolkitError` + stable error codes, `toUint8Array` binary contract, `sniffFormat` magic bytes, ZIP-bomb / Zip Slip / ZIP64 / office-polyglot guards (`inspectZip`, `assertSafeArchive`, `assertOfficeArchive`), `sanitizeFilename`, abort/timeout/progress contracts, `ToolDescriptor` types.                                                                                                                                                                                                                                                                                                                                                                                      |
| [`@leviro/toolkit-text`](./packages/text)           | 0.2.0   | core                                                                      | `markdownToWhatsapp` (locale-neutral table blocks), `removeTashkeel`, `normalizeArabic`, `normalizeDigits`, `detectScript`/`arabicLetterRatio`, `countTextStats`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| [`@leviro/toolkit-data`](./packages/data)           | 0.1.0   | core, js-yaml, fast-xml-parser                                            | `formatJson`/`validateJson`/`jsonToTypeScript`, `parseCsv`/`serializeCsv` (formula-injection guard), `parseYaml`/`dumpYaml`, `parseXml`/`serializeXml` (bounded entity expansion), `convertData` (JSON↔YAML↔CSV↔XML). Subpaths `/json` `/csv` `/yaml` `/xml`.                                                                                                                                                                                                                                                                                                                                                                                                                       |
| [`@leviro/toolkit-pdf`](./packages/pdf)             | 0.2.0   | core, @leviro/toolkit-image (pdf-lib inlined; `pdfjs-dist` optional peer) | `mergePdf` (input-order page contract), `splitPdf` (strict-range extract + chunked burst), `organizePdf` (reorder/drop/duplicate + rotation), `inspectPdf` (geometry/metadata/encrypted verdict), `parsePageRanges` (strict by default; tolerant mode), bounded image-to-PDF `jpegForPdf`/`rasterWithinBudget`/`imagesToPdf`/`inspectImageHeader`/`planRasterWithinBudget`. Byte/page/pixel/output budgets, typed encrypted/malformed handling, per-page progress + cancellation. Subpaths `/browser-render` (PNG pages, caller-injected canvas), `/text-extract`, `/manifest` (12 descriptors); pdfjs-dist is a lazy optional peer, never bundled.                                 |
| [`@leviro/toolkit-documents`](./packages/documents) | 0.1.0   | core (fflate, pdf-lib)                                                    | Bomb-guarded `parseXlsx` (bounded inflation, formula cached-results), typed `buildXlsx` with formula neutralisation, and Unicode/Arabic-capable `generatePdfText` with caller-provided TTF bytes (no font assets ship, so no OFL obligations travel). Subpaths `/xlsx` `/pdf-text` `/manifest`.                                                                                                                                                                                                                                                                                                                                                                                     |
| [`@leviro/toolkit-audio`](./packages/audio)         | 0.1.0   | core                                                                      | Pure FFmpeg argument builders: `trimAudio` (stream-copy default), `extractAudio` (`-vn`, mp3 default), `convertAudio` (format required; lossless-bitrate rejection), `toVoiceNote` (mono Opus/Ogg). Whitelist-only formats/codecs, validated numbers, `%input%`/`%output%` tokens — no engine bundled; execution via an injected `FfmpegRunner`. Subpath `/manifest`.                                                                                                                                                                                                                                                                                                               |
| [`@leviro/toolkit-video`](./packages/video)         | 0.1.0   | core (`@ffmpeg/ffmpeg` optional peer, browser only)                       | Pure builders `muteVideo`/`trimVideo`/`convertVideo`, media-tier limits (250 MB full / 75 MB reduced), `/node-ffmpeg` runner (external binary, `spawn` shell:false, SIGTERM→SIGKILL cancel, byte budgets) and `/browser-ffmpeg` wrapper (caller-supplied `@ffmpeg/ffmpeg` + self-hosted core, terminate-on-cancel). No FFmpeg binary or GPL WASM core ships. Subpaths `/node-ffmpeg` `/browser-ffmpeg` `/manifest`.                                                                                                                                                                                                                                                                 |
| [`@leviro/toolkit-utils`](./packages/utils)         | 0.1.0   | core (`qrcode`, `adhan` optional peers)                                   | `/crypto` (CSPRNG password/secret/UUID, `secureInt` with rejection sampling, SHA-256 via WebCrypto/Node, entropy math), `/encoding` (strict base64, hex/bin/dec, number bases, **decode-only** JWT, query params), `/codes` (Code-128B+SVG, vCard 3.0, WiFi-QR payload), `/dates` (age, duration, TZ meeting slots, Hijri Umm al-Qura, cron parse/next-run), `/calculators` (units, BMI, TDEE Mifflin-St Jeor, VAT, tip, discount, GPA, zakat with caller-provided prices), `/color` (hex/rgb/hsl, WCAG contrast, palettes), `/qr` (`qrMatrix`/`qrSvg`/`qrDataUrl` + ECC step-down, optional `qrcode` peer), `/prayer-times` (optional `adhan` peer), `/manifest` (33 descriptors). |
| [`@leviro/toolkit-image`](./packages/image)         | 0.1.0   | core (`sharp` optional peer, Node only)                                   | Bounds-hardened `parseExif` (range-checked DataView reads, 256-entry IFD cap, cycle-guarded pointers), fail-closed `stripJpegMetadata` (lossless marker walk; rotated Exif/ICC/unusual SOF refused, never returns unstripped bytes), `jpegForPdf`, `computeResize`/`computeCrop`/`fitCropToRatio`/`planTransform` with pixel-ceiling checks before allocation, `SOCIAL_PRESETS`, strict image⇄data-URI (capped before atob). `/browser` (Canvas2D, injectable DOM, pixel-bomb guard), `/node-sharp` (bounded decode, `limitInputPixels`, typed ENGINE_MISSING), `/manifest`.                                                                                                        |

## Install

```sh
npm install @leviro/toolkit-core
# or pnpm / yarn / bun
```

No peer dependencies are required for any core API. No Leviro account, no API key, no telemetry, no network calls.

```ts
import {
  ToolkitError,
  toUint8Array,
  sniffFormat,
  assertSafeArchive,
  sanitizeFilename,
} from '@leviro/toolkit-core';

const bytes = await toUint8Array(file, { maxBytes: 50 * 1024 * 1024 });
const format = sniffFormat(bytes); // { category: 'pdf', mime: 'application/pdf', ext: '.pdf' }
assertSafeArchive(bytes, 'XLSX'); // throws ToolkitError('ARCHIVE_BOMB' | ...) before any decompression
const name = sanitizeFilename(inputName, { suffix: 'split', ext: '.pdf' });
```

Works in Node.js ≥ 20 (ESM and CJS), all evergreen browsers, and edge runtimes.

## Development

```sh
pnpm install
pnpm verify        # lint + typecheck + build + test + size-limit + consumer & browser smoke + package & compliance gates
```

- `pnpm lint` — Biome
- `pnpm typecheck` — strict TypeScript (`NodeNext`)
- `pnpm build` — tsup dual ESM/CJS + declarations
- `pnpm test` — Vitest unit + adversarial tests
- `pnpm test:consumer` — installs the **packed tarball** into isolated temp projects (ESM, CJS, esbuild CJS bundle) and runs them
- `pnpm test:browser` — runs the same core suite inside headless Chromium
- `pnpm test:compliance` — packs every tarball and asserts `LICENSE`, `README.md`, and (for packages bundling third-party code) `THIRD_PARTY_NOTICES.md` with the exact per-dependency copyright attributions actually ship inside the artifact
- `pnpm test:docker` — installs the packed tarballs into a clean `node:24-slim` container and runs the PDF pipeline (CI runs it; exits 2 when no local Docker daemon)
- `pnpm test:sea` — Node SEA feasibility harness: packed tarball → esbuild CJS bundle → injected into a real Node single-executable (exits 2 when postject is unavailable)

## Governance

- [CONTRIBUTING.md](./CONTRIBUTING.md) — no copyleft deps, adversarial fixture requirements, Arabic/Unicode checklist.
- [SECURITY.md](./SECURITY.md) — responsible disclosure.
- [NOTICE](./NOTICE) — third-party attributions.
- [docs/LEVIX-INTEGRATION.md](./docs/LEVIX-INTEGRATION.md) — how a bundled Levix-style consumer consumes these packages (runtime ports, injected engines, capability manifests).
- [docs/FINAL-STATUS.md](./docs/FINAL-STATUS.md) — verified state per commit: test counts, gate results, and the honest list of what is skipped or unproven.
- Releases: Changesets + npm OIDC Trusted Publishing with provenance (see `.github/workflows/release.yml`; publishing is owner-gated).

## License

MIT — see [LICENSE](./LICENSE).
