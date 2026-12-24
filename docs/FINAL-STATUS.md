# Final status — Leviro Toolkit

Snapshot of what exists, what was verified, and what is deliberately not
claimed. Every number below was measured on the `feat/pdf-0.2.0` branch
(PR #11, 2026-12-24, based on `main` at `e97b8e4`); re-run the named commands
to reproduce.

## Packages on main

9 publishable packages, workspace `@leviro/*`, dual ESM+CJS + `.d.ts`,
granular subpath exports:

| Package             | Version | Tests (pass/skip) | Runtime deps                   | Optional peers      |
| ------------------- | ------- | ----------------- | ------------------------------ | ------------------- |
| `toolkit-core`      | 0.1.0   | 91                | **none**                       | —                   |
| `toolkit-text`      | 0.2.0   | 282               | core                           | markdown/html peers |
| `toolkit-data`      | 0.1.0   | 166               | core, js-yaml, fast-xml-parser | —                   |
| `toolkit-pdf`       | 0.2.0   | 188               | core, image (pdf-lib inlined)  | `pdfjs-dist`        |
| `toolkit-documents` | 0.1.0   | 26                | core (fflate, pdf-lib)         | —                   |
| `toolkit-audio`     | 0.1.0   | 21                | core                           | —                   |
| `toolkit-video`     | 0.1.0   | 40                | core                           | `@ffmpeg/ffmpeg`    |
| `toolkit-utils`     | 0.1.0   | 159               | core                           | `qrcode`, `adhan`   |
| `toolkit-image`     | 0.1.0   | 123 + 1 skipped   | core                           | `sharp` (Node only) |
| **Total**           |         | **1096 + 1 skip** |                                |                     |

Merged in order (PR → merge commit): #1 `8f48eaf` core hardening ·
#2 `edfa519` data + compliance · #3 `82b5c06` pdf · #4 `e184c0c` documents ·
#5 `849ab66` audio+video · #6 `004111f` text 0.2.0 · #7 `23b9164` image ·
#8 `e6ab790` utils · #9 `3563d30` neutral provenance narrative · #10 `e97b8e4`
docs/status; PR #11 adds `toolkit-pdf` 0.2.0 (bounded images-to-PDF, optional
`pdfjs-dist` peer subpaths `/browser-render` + `/text-extract`, `/manifest`).

## Verification state at that commit

All gates green locally and in CI (`.github/workflows/ci.yml`, Node 20/22/24
matrix legs, plus CodeQL `javascript-typescript` and `actions`):

- `pnpm build` + `pnpm typecheck` — clean.
- Unit + adversarial suites: **1096 passed, 1 skipped** (see "Skipped" below).
- `pnpm lint` — 0 errors, 0 warnings (repo baseline: informational only).
- Size budgets (`size-limit`) — enforced per entry; pdf root ≤ 190 kB
  (measured 188.9 kB; raised from 185 kB for 0.2.0 image/assembly code),
  `/browser-render` ≤ 8 kB (4.66 kB), `/text-extract` ≤ 8 kB (3.82 kB),
  `/manifest` ≤ 4 kB (1.35 kB), core ≤ 5 kB, documents root ≤ 535 kB, etc.
- License gate — PASS: 209 packages audited, coverage verified for all 10
  workspace importers. No LGPL/AGPL/copyleft runtime material in any default
  entry; `sharp` stays optional-peer-only (its LGPL libvips closure fails the
  gate, and the gate was not weakened); `pdfjs-dist` (Apache-2.0) is an
  optional peer + devDependency, never bundled or installed by default.
- SBOM — `node scripts/sbom.mjs --check`: 223 components match the lockfile.
- Consumer smoke — packed tarballs installed into isolated projects: Node
  ESM, Node CJS, esbuild single-file CJS (SEA simulation): PASS.
- Browser smoke — core suite in headless Chromium: 19 checks PASS.
- Package gates + pack compliance — 9 tarballs carry LICENSE/README;
  third-party bundles carry exact attributions: PASS.
- Docker (`node:24-slim` install + PDF pipeline) — runs in CI; skipped
  locally (no daemon; exits 2 by design).

The one known test flake: under fully sequential workspace runs on a loaded
machine, a pdf timing-sensitive assertion and (historically) a text timing
assertion have each failed once and passed on immediate re-run. CI runs the
matrix in parallel and has been green on every merge.

## Deliberately skipped / not claimed

- **1 skipped test in toolkit-image**: the real-sharp test. `sharp` is not a
  devDependency (license gate: LGPL libvips), so the test self-skips when the
  peer is absent. Real-engine evidence exists out-of-graph instead —
  `/tmp/opencode/sharp-verify/verify.mjs` (metadata round-trip, 64×48→32×24
  resize, `PIXEL_LIMIT_EXCEEDED` via sharp's own limit), recorded in
  `docs/DEPENDENCY-AUDIT.md` §sharp.
- **Android: unverified.** No Android runtime was exercised.
- **browser-ffmpeg**: the wrapper contract is tested; a real `@ffmpeg/core`
  WASM load was not (self-hosting the core is a caller decision).
- **Node SEA**: feasibility proven by `scripts/sea-verify.mjs` (postject
  injection into a real node binary); Node's SEA remains experimental and
  the entry must be CJS.
- **npm publication: disabled.** The Release workflow's publish step is
  gated behind the repository variable `TOOLKIT_PUBLISH_ENABLED` and is off.
  Nothing is on npm; no visibility or permission changes were made.
- **Release workflow is red on main.** Every main push runs it and it fails
  at "GitHub Actions is not permitted to create or approve pull requests".
  The workflow file already requests `contents: write` +
  `pull-requests: write`; the org-level setting
  _Settings → Actions → General → Workflow permissions_ disallows write for
  workflows. Fixing it is an owner action in the org UI (repo-level override
  returns 409). Not a code defect; documented here per agreement.

## Known limitations (honest list)

- `toolkit-pdf` 0.2.0 adds `/browser-render` and `/text-extract` only behind
  the optional `pdfjs-dist` peer (lazy-loaded, never bundled; missing peer →
  typed `ENGINE_MISSING`). Rendering needs a caller-supplied canvas (DOM-free
  root entry); text extraction is content-stream order, not layout reading
  order, and is not OCR. PDF.js may process owner-password-only encrypted PDFs
  (empty user password); password-protected inputs map to `ENCRYPTED_INPUT`.
  `jpegForPdf` / conversion paths need an injected engine or optional `sharp`
  peer for non-JPEG / transformed inputs; PNG fast paths do not strip metadata.
  Package root size budget was genuinely raised 185 → 190 kB for 0.2.0.
- `toolkit-documents` ships **no font assets** — Unicode PDFs require
  caller-provided TTF bytes; standard-WinAnsi documents stay Helvetica.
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
pnpm -r --filter "./packages/*" --workspace-concurrency=1 test
pnpm lint
node scripts/license-check.mjs && node scripts/sbom.mjs --check
pnpm test:consumer && pnpm test:browser && pnpm test:pack
node scripts/pack-compliance.mjs
```
