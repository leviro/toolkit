# Levix integration guide

How Levix (and any consumer with the same shape — bundled desktop/mobile
shell, edge workers, plain web) consumes the `@leviro/toolkit-*` packages.

Every claim below is enforced by a gate in this repository; the gate that
proves it is named.

## 1. Runtime ports

Each package ships dual ESM+CJS builds with declarations, and is verified
against every port Levix targets:

| Port                                                  | Verified by                                                      |
| ----------------------------------------------------- | ---------------------------------------------------------------- |
| Node ESM (`import`)                                   | `pnpm test:consumer` (packed tarball, isolated project)          |
| Node CJS (`require`)                                  | `pnpm test:consumer`                                             |
| esbuild single-file CJS bundle (Levix SEA simulation) | `pnpm test:consumer`                                             |
| Real Node SEA executable (postject)                   | `scripts/sea-verify.mjs` (feasibility harness; exit 2 = skipped) |
| Evergreen browsers                                    | `pnpm test:browser` (headless Chromium)                          |
| Clean-container install                               | `pnpm test:docker` (`node:24-slim`, run in CI)                   |

Node SEA caveat, stated plainly: Node's SEA is experimental and its entry
point must be CommonJS. A SEA consumer uses
`require('@leviro/toolkit-<pkg>')` inside an esbuild bundle — the path the
harness proves — and the ESM build is not injectable.

## 2. The zero-dependency rule, and what it buys

- `@leviro/toolkit-core` has **zero runtime dependencies**, verified in CI
  (`pnpm --filter @leviro/toolkit-core list --prod --depth 0`).
- Every other package keeps heavy or platform-specific engines out of the
  default entry (PD-04). Engines arrive one of two ways:
  - **Optional peer subpath** — `@leviro/toolkit-video/node-ffmpeg`,
    `/browser-ffmpeg`; `@leviro/toolkit-image/node-sharp`, `/browser`;
    `qrcode`/`adhan` peers in toolkit-utils; `pdfjs-dist` peers in
    toolkit-pdf (0.2.0+). None of these install with the package; a missing
    engine is a typed `ENGINE_MISSING`, never a crash.
  - **Injected runner** — audio/video argument builders return a validated
    `FfmpegPlan`; execution belongs to a caller-supplied `FfmpegRunner`.
- Size budgets are CI-enforced per entry (`size-limit` in each
  `package.json`), measured on the bundle a consumer actually ships — the
  pdf-lib closure is inlined into the pdf root entry so the number is real.

## 3. Capability catalogs

`ToolDescriptor[]` manifests (root `core` types; concrete lists exported from
`/manifest` in text, audio, video, utils, image, documents) describe each
tool: stable dotted id (`pdf.merge`), package, runtimes, `pure` flag,
default limits. A catalog generated from these manifests is a source of
truth, not a copied list — this is the intended feed for Levix's capability
registry. Manifest entries carry zero runtime cost unless consumed.

## 4. Audio/video: Levix's FFmpeg story

The toolkit never ships an FFmpeg binary or a GPL WASM core. Integration
options, in order of typical use:

1. **Levix server/Node** — `/node-ffmpeg` spawns a caller-installed external
   binary (`spawn`, `shell: false`, SIGTERM→SIGKILL cancellation, byte
   budgets). The binary's licensing and provenance are the deployment's
   concern; nothing in the toolkit carries it.
2. **Levix web/mobile-web** — `/browser-ffmpeg` wraps a caller-supplied
   `@ffmpeg/ffmpeg` with a self-hosted core. The core URL, its license, and
   its hosting are caller decisions.
3. **Voice notes** — `toVoiceNote` builds the mono-Opus-in-Ogg argument set
   (32 kbps default) messaging apps expect; feed it to whichever runner Levix
   uses.

What the toolkit guarantees in all three cases is the argument layer:
whitelist-only formats/codecs, validated numbers, media-tier limits, honest
cancellation and progress.

## 5. Images: the sharp question

`sharp` stays an **optional peer, Node-only** (`/node-sharp`). It is
deliberately not a devDependency either: its LGPL-3.0 libvips closure fails
the repository license gate, and the gate is not weakened for convenience.
The real-engine behavior is evidenced out-of-graph instead (see
`docs/DEPENDENCY-AUDIT.md`): metadata parse, 64×48→32×24 resize, and
`limitInputPixels` enforcement against actual sharp. In a Levix build that
ships sharp anyway, `/node-sharp` is the only import needed; where it doesn't,
`/browser` (Canvas2D, injectable DOM) covers the web path and the pure
entries (EXIF parse, fail-closed JPEG strip, resize planning) need no engine
at all.

## 6. Documents: fonts stay the caller's

`generatePdfText` takes TTF bytes from the caller — the package ships no font
assets, so no OFL obligations travel with it. Levix bundles its own typeface
(e.g. Tajawal, OFL-1.1, with `OFL.txt` + `NOTICE`) and passes the bytes.
Standard-font documents stay Helvetica by default; font bytes are only needed
when the text leaves WinAnsi (Arabic, Cyrillic, CJK).

## 7. What Levix gets for free, and what it must not assume

Free: no network calls, no telemetry, no account or API key anywhere in the
toolkit; typed errors with stable codes; byte/page/pixel budgets enforced
before allocation; cancellation and progress contracts; ZIP-bomb/Zip-Slip/
formula-injection guards on the parsing paths.

Do not assume:

- **No engine is present** unless Levix installed and injected it.
- **Decode-only is decode-only** — toolkit-utils' JWT module never verifies a
  signature; Levix must verify with its own key material.
- **Android is unverified.** Nothing here was tested on Android runtimes;
  treat `/node-ffmpeg` and `/browser-ffmpeg` paths there as unproven until
  tested.
- **Publishing is disabled.** Packages are not on npm; Levix consumes workspace
  builds or packed tarballs until the owner enables publication.
