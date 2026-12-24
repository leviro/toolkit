# Final status — Leviro Toolkit

Snapshot of what exists, what was verified, and what is deliberately not
claimed. Counts below are measured on the current workspace snapshot;
re-run the named commands to reproduce.

## Packages

9 publishable packages, workspace `@leviro/*`, dual ESM+CJS + `.d.ts`,
granular subpath exports and tool manifests:

| Package             | Version | Tests (pass/skip) | Runtime deps                            | Optional peers      |
| ------------------- | ------- | ----------------- | --------------------------------------- | ------------------- |
| `toolkit-core`      | 0.1.0   | 91                | **none**                                | —                   |
| `toolkit-text`      | 0.2.0   | 319               | core                                    | markdown/html peers |
| `toolkit-data`      | 0.1.0   | 209               | core (js-yaml, fast-xml-parser inlined) | —                   |
| `toolkit-pdf`       | 0.2.0   | 212               | core, image (pdf-lib inlined)           | `pdfjs-dist`        |
| `toolkit-documents` | 0.1.0   | 55                | core; external pdf-lib, fontkit, fflate | —                   |
| `toolkit-audio`     | 0.1.0   | 28                | core                                    | —                   |
| `toolkit-video`     | 0.1.0   | 70                | core                                    | `@ffmpeg/ffmpeg`    |
| `toolkit-utils`     | 0.1.0   | 173               | core                                    | `qrcode`, `adhan`   |
| `toolkit-image`     | 0.1.0   | 154 + 1 skipped   | core                                    | `sharp` (Node only) |
| **Total**           |         | **1311 + 1 skip** |                                         |                     |

Every package has a physical `LICENSE`, `README.md`, and (where third-party
code is bundled or depended on) `THIRD_PARTY_NOTICES.md` in its tarball.
`@leviro/toolkit-core` remains zero-dependency. Optional peers are never
bundled or loaded at default/manifest import time.

## Verification state

- `pnpm build` + `pnpm typecheck` — clean.
- Unit + adversarial suites (`pnpm test:report`): **1311 passed, 1 skipped**
  with local FFmpeg available; the one skip is the optional real-`sharp` test
  when the peer is absent (reported explicitly by the reporter). CI runs
  Node 20/22/24 matrix legs, a fail-closed real-FFmpeg job, a real-Chromium
  browser job, and a packaging job.
- `pnpm lint` — 0 errors, 0 warnings (informational diagnostics only).
- Size budgets (`size-limit`) — enforced per entry: pdf root ≤ 195 kB
  (measured 191.64 kB; raised from 190 kB for the hardened PDF text flow),
  `/browser-render` ≤ 8 kB (5.12 kB), `/text-extract` ≤ 8 kB (4.53 kB),
  `/manifest` ≤ 4 kB (1.35 kB), documents root ≤ 535 kB (519.73 kB),
  core ≤ 5 kB (2.92 kB), data root ≤ 50 kB (47.97 kB), etc.
- License gate — PASS: 223 packages audited, direct and transitive lockfile
  coverage verified for 10 workspace importers. No LGPL/AGPL/copyleft runtime
  material in any default entry; `sharp` stays optional-peer-only (its LGPL
  libvips closure is not in the lockfile). `@pdf-lib/fontkit@1.1.1`
  provenance is recorded with upstream/fork evidence and artifact integrity
  pins in `THIRD_PARTY_NOTICES.md` and `docs/DEPENDENCY-AUDIT.md`.
- SBOM — `node scripts/sbom.mjs --check`: 223 components match the lockfile
  and runtime/development classification.
- Manifest consistency — `pnpm test:manifest`: 9 packages, 113 descriptors
  matched to built exports and package versions.
- Consumer smoke — packed tarballs installed into isolated projects: all nine
  packages and public subpaths across Node ESM, CJS, TypeScript `NodeNext`,
  esbuild browser/worker and Node bundles, single-file CJS, absent optional
  peers, and installed peer functionality: PASS (12/12 checks).
- Browser smoke — real headless Chromium: 30 checks PASS across core/text/data,
  Canvas/ImageBitmap pixel transforms (resize fit/cover/exact, upscale,
  rotation/mirror, transparency/JPEG matte, budgets/abort), PDF pipeline, and
  PDF.js worker text extraction/rendering.
- Package gates + pack compliance — 9 tarballs carry LICENSE/README and
  required notices with exact attribution markers, and contain no
  internal-reference markers: PASS.
- Node SEA — all nine packed tarballs bundled to CJS and run inside a real
  Node single executable: PASS locally. Docker (`node:24-slim` install and
  cross-package checks) runs in CI with `REQUIRE_DOCKER=1`; it is skipped
  locally when no daemon is reachable.
- Release rehearsal (`pnpm test:rehearsal`) runs in a disposable copy: changeset
  consumption, version bumps, changelog generation, manifest version sync,
  internal dependency rewriting, publication order, and packed file lists are
  verified. Current pending changesets plan minor bumps for all nine packages
  (`0.1.0 → 0.2.0`, and `0.2.0 → 0.3.0` for text/pdf); notably
  `@leviro/toolkit-pdf` already declares 0.2.0 while its pending minor note
  describes 0.2.0. Pending changesets and package versions were left untouched
  for owner review before a real release.

## Deliberately skipped / not claimed

- **1 skipped test in toolkit-image**: the real-sharp test. `sharp` is not a
  devDependency (the license gate excludes its LGPL libvips closure), so the
  test self-skips when the peer is absent. Real-engine evidence exists
  out-of-graph (metadata round-trip, resize, and pixel-limit enforcement via
  sharp's own limit) and is recorded in `docs/DEPENDENCY-AUDIT.md`.
- **Android: unverified.** No Android runtime was exercised. An opt-in
  reproducible harness is documented in `docs/ANDROID-SMOKE.md`
  (`pnpm test:android`); exit code 2 means skipped/unverified until device
  evidence exists.
- **browser-ffmpeg**: the wrapper contract is tested; a real `@ffmpeg/core`
  WASM load is not (self-hosting the core is a caller decision). No GPL/LGPL
  WASM core is bundled, fetched, or simulated as real.
- **Node SEA**: feasibility proven by `scripts/sea-verify.mjs` across all nine
  packed tarballs; Node's SEA remains experimental and the entry must be CJS.
- **npm publication: disabled.** `scripts/publish-gate.mjs` no-ops unless the
  repository variable `TOOLKIT_PUBLISH_ENABLED` is exactly `true` and the
  same-workflow verification job passed for the exact commit and the commit
  is a demonstrated version-packages release commit. Nothing is published.
- **Release PR creation permissions** are repository configuration; if
  Actions is not permitted to create pull requests, an owner must adjust that
  setting in the repository UI.

## Known limitations (stated, not hidden)

- `toolkit-pdf` adds `/browser-render` and `/text-extract` only behind the
  optional `pdfjs-dist` peer (lazy-loaded, never bundled; missing peer → typed
  `ENGINE_MISSING`). Rendering needs a caller-supplied canvas (DOM-free root
  entry); text extraction is content-stream order, not layout reading order,
  and is not OCR. PDF.js may process owner-password-only encrypted PDFs (empty
  user password); password-protected inputs map to `ENCRYPTED_INPUT`.
  `jpegForPdf` / conversion paths need an injected engine or optional `sharp`
  peer for non-JPEG / transformed inputs; PNG fast paths do not strip
  metadata. Package root size budget was raised 185 → 190 → 195 kB for the
  added 0.2.0 and hardened PDF functionality (measured 191.64 kB).
- `toolkit-documents` keeps `pdf-lib`, `@pdf-lib/fontkit`, and `fflate`
  external (installed dependencies) and ships **no font assets** — Unicode
  PDFs require caller-provided TTF bytes; standard-WinAnsi documents stay
  Helvetica.
- `toolkit-audio`/`video` ship argument builders only; execution engines are
  injected. No FFmpeg binary or GPL WASM core travels with these packages.
- toolkit-utils' JWT module is decode-only by design and says so in its type
  names; it never verifies signatures.
- The toolkit targets Node ≥ 20; small-ICU Node builds lack timezone data
  beyond UTC and fail loudly (`INVALID_INPUT`) rather than guessing.

## Reproducing this document

```sh
pnpm install --frozen-lockfile
pnpm build && pnpm typecheck
pnpm test:report
pnpm lint
node scripts/license-check.mjs && node --test scripts/license-check.test.mjs
pnpm test:manifest && pnpm sbom:check
pnpm test:consumer && pnpm test:browser && pnpm test:pack
pnpm test:compliance && pnpm test:sea && pnpm test:rehearsal
```
