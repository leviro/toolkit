# Dependency Audit

Retroactive audit of every dependency in the Leviro Toolkit resolved tree,
plus the forward-looking record for `@leviro/toolkit-data`. Format per
`docs/DEPENDENCY-POLICY.md` §3 and `docs/LICENSE-POLICY.md` §4.

Audit date: **2026-12-23**. Method: `pnpm licenses list --json` at the
current lockfile (`pnpm-lock.yaml`, frozen), license files read from the
installed packages under `node_modules/.pnpm/`, advisories checked against
the GitHub Advisory Database and `npm audit`.

## 1. Production runtime dependencies

### `@leviro/toolkit-core` — zero dependencies

Verified: `pnpm --filter @leviro/toolkit-core list --prod --depth 0` → no
dependencies. Invariant 1 (AGENTS.md). Nothing to audit.

### `@leviro/toolkit-text` — one dependency

| Field                      | Value                                                                                          |
| -------------------------- | ---------------------------------------------------------------------------------------------- |
| Package                    | `@leviro/toolkit-core@0.1.0` (workspace)                                                       |
| Direct/transitive          | direct                                                                                         |
| Classification             | runtime                                                                                        |
| SPDX                       | MIT                                                                                            |
| License source             | `LICENSE` at repo root                                                                         |
| Purpose/necessity          | Shared error contract (`ToolkitError`) + binary/ZIP guards. In-house; no external alternative. |
| Alternatives               | Duplicating the contract per package (breaks `instanceof` across packages — rejected, PD-01).  |
| Redistribution obligations | None beyond repo MIT license.                                                                  |
| Security findings          | None.                                                                                          |
| Status                     | **Approved**                                                                                   |

### `@leviro/toolkit-text` 0.2.0 — optional peer engines (marked, turndown)

| Package              | Version | Role                                       | SPDX                 | Verified license source                                                                                |
| -------------------- | ------- | ------------------------------------------ | -------------------- | ------------------------------------------------------------------------------------------------------ |
| `marked`             | 17.0.6  | OPTIONAL peer of `/markdown` subpath       | MIT                  | `package.json` of the installed package; MIT LICENSE.md present.                                       |
| `turndown`           | 7.2.5   | OPTIONAL peer of `/html-to-markdown`       | MIT                  | `package.json` of the installed package; MIT LICENSE present.                                          |
| `@mixmark-io/domino` | 2.3.0   | transitive of turndown (Node DOM fallback) | BSD-2-Clause AND MIT | Installed LICENSE file ships the full Mozilla BSD-2-Clause AND Google MIT texts (verified 2026-12-23). |

All three are OPTIONAL peers (or transitive of one): the toolkit-text root
entry stays zero-dependency, and none of them is imported unless the caller
installs the peer and uses the subpath. The compound `(BSD-2-Clause AND
MIT)` for domino was admitted to the license gate as a compound of two
already-allowlisted permissive licenses (see `scripts/license-check.mjs`
comment). `pnpm audit --audit-level=high` clean (2026-12-23).

**Status: Approved.**

### `@leviro/toolkit-pdf` — pdf-lib closure (engine evaluation)

Five packages, all license files read from the installed versions (2026-12-23).
Engine selection, measured and evidence-based:

| Candidate        | Version | License      | Verdict                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------- | ------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **pdf-lib**      | 1.17.1  | MIT          | **Adopted** for reading/writing. Pure JS (no native/WASM), Browser+Node, works offline. Merge/split/organize/inspect all map to its API. 1.17.1 is the latest release (maintenance-stale since 2022 but stable, no open high advisories per `pnpm audit`, and the API surface the toolkit uses is frozen). ~179 kB gzip inlined in 0.1.0 (188.9 kB with 0.2.0 image/assembly code) — the honest cost of a real PDF engine. |
| mupdf (npm/WASM) | 1.28.x  | **AGPL-3.0** | **Rejected — license.** Copyleft is hard-prohibited (`LICENSE-POLICY` §2, license gate `BANNED` list). Also multi-MB WASM and native-binding distribution. Not "unmaintained" — simply not distributable under this policy.                                                                                                                                                                                                |
| pdfjs-dist       | 6.x     | Apache-2.0   | **Adopted as an optional peer for `/browser-render` and `/text-extract` only** (0.2.0). A renderer/parser: no merge, no page copying, no document writing — so pdf-lib remains the write engine, and pdfjs-dist is lazy-loaded only when those opt-in subpaths are used. 37 MB unpacked, never bundled in any entry; missing peer → typed `ENGINE_MISSING`.                                                                |
| pdfkit           | —       | MIT          | **Rejected — capability.** Write-only document builder; cannot read/merge/split existing PDFs.                                                                                                                                                                                                                                                                                                                             |
| hand-rolled      | —       | —            | **Rejected — correctness.** PDF is a container standard with xref tables, object streams, encryption, font embedding; the DEPENDENCY-POLICY "genuine complexity" clause says use the maintained library. A from-scratch parser is a security surface, not a feature.                                                                                                                                                       |

| Package                   | Version | Direct/Transitive            | Classification | SPDX         | Verified license source                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------- | ------- | ---------------------------- | -------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pdf-lib`                 | 1.17.1  | direct                       | runtime        | MIT          | `node_modules/.pnpm/pdf-lib@1.17.1/.../LICENSE.md` — "Copyright (c) 2019 Andrew Dillon"                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `@pdf-lib/standard-fonts` | 1.0.0   | transitive (pdf-lib)         | runtime        | MIT          | LICENSE.md present — "Copyright (c) 2018 Andrew Dillon"                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `@pdf-lib/upng`           | 1.0.1   | transitive (pdf-lib)         | runtime        | MIT          | LICENSE present — "Copyright (c) 2017 Photopea"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `pako`                    | 1.0.11  | transitive (pdf-lib)         | runtime        | MIT AND Zlib | LICENSE present — "(The MIT License) Copyright (C) 2014-2017 by Vitaly Puzrin and Andrei Tuputcyn". package.json declares `(MIT AND Zlib)`: ALL obligations are honored — the shipped notices reproduce the MIT grant AND the full Zlib license text with its three restrictions AND both copyright attributions (pako: Vitaly Puzrin and Andrei Tuputcyn; underlying zlib work: Jean-loup Gailly and Mark Adler), asserted inside the tarball by `pack-compliance` markers. Allowlist admits the dual declaration on that evidence. |
| `tslib`                   | 1.14.1  | transitive (pdf-lib closure) | runtime        | 0BSD         | LICENSE.txt present — "Copyright (c) Microsoft Corporation" (full text in notices)                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

Security: `pnpm audit --audit-level=high` clean on the closure (2026-12-23).
`pdf-lib` is declared in `devDependencies` and inlined into `dist/index.mjs` /
`dist/index.cjs` via `tsup` `noExternal` (verified zero runtime imports of
`pdf-lib` in `dist`), so consumers do not install a duplicate `pdf-lib`
closure at runtime. The root `size-limit` budget was reconciled from `190 kB`
to `195 kB` (measured local output `191.64 kB` gzipped; subpath limits `8 kB`
/ `8 kB` / `4 kB` remain unchanged). Notices ship in
`packages/pdf/THIRD_PARTY_NOTICES.md` inside the published tarball, asserted
by `scripts/pack-compliance.mjs`.

### `@leviro/toolkit-pdf` 0.2.0 — workspace image dep + optional `pdfjs-dist` peer

Runtime dependencies: workspace `@leviro/toolkit-core` and `@leviro/toolkit-image`
(MIT, pure-JS root entry only; no third-party runtime deps of its own), while
the pdf-lib closure above is `tsup`-inlined at build time. `/browser-render`
and `/text-extract` lazy-load an OPTIONAL peer; it is never bundled and not
required for the root entry or `/manifest`:

| Package           | Version | Role                                                                                                | SPDX       | Verified license source                                                                                                                                                                                                                                                                                                                        |
| ----------------- | ------- | --------------------------------------------------------------------------------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pdfjs-dist`      | 6.5.438 | OPTIONAL peer of `/browser-render` + `/text-extract` (+ devDep for real-engine tests)               | Apache-2.0 | `packages/pdf/node_modules/pdfjs-dist/LICENSE` (full Apache License 2.0 January 2004 text); `package.json` declares `Apache-2.0`. No top-level NOTICE file ships in the installed package (verified 2026-12-24); `cmaps/`, `iccs/`, `wasm/` carry their own license files. Consumer-installed peer — not bundled/redistributed by toolkit-pdf. |
| `@napi-rs/canvas` | 1.2.1   | OPTIONAL dependency of `pdfjs-dist` (Node canvas backend, only pulled when pdfjs-dist is installed) | MIT        | `node_modules/.pnpm/@napi-rs+canvas@1.2.1/node_modules/@napi-rs/canvas/LICENSE` — "MIT License, Copyright (c) 2020 lynweklm@gmail.com". Platform binary package `@napi-rs/canvas-linux-x64-gnu@1.2.1` declares MIT; ships `sbom.cdx.json` and the `.node` binary, no separate LICENSE file (parent LICENSE covers).                            |
| `sharp`           | 0.35.6  | OPTIONAL peer of toolkit-image `/node-sharp` (unchanged)                                            | Apache-2.0 | See toolkit-image section below — never installed in this graph; libvips binaries are LGPL-3.0 and banned.                                                                                                                                                                                                                                     |

`pnpm audit --audit-level=high` clean, license gate PASS with these packages
in the dev/optional closure (2026-12-24); `auto-install-peers=false` keeps
pdfjs-dist out of consumers' installs unless they opt in. The real PDF.js
legacy build is exercised by tests in-repo; `@napi-rs/canvas` is resolved only
from pdfjs-dist's own optional dependency for those tests, never declared by
this repo's packages.

**Status: Approved.**

### Bundled font metrics and assets audit (2026-12-23, acceptance pass)

What `@leviro/toolkit-pdf` actually bundles from the pdf-lib closure, at the
asset level — inspected from the installed packages:

- **`@pdf-lib/standard-fonts` 1.0.0 (MIT, © 2018 Andrew Dillon)** contains
  **no binary font files** — no `.ttf`, `.otf`, or `.woff*` anywhere in the
  package (verified by recursive search). Its payload is compressed JSON
  **metrics and encoding tables** for the PDF standard-14 font families
  (Helvetica/Courier/Times/Symbol/ZapfDingbats: `*.compressed.json` per
  family plus `Encoding.js`). PDF output references the standard fonts
  **by name** (they are not embedded), so no typeface is redistributed and
  no font-licensing (e.g. embed-restriction) question arises. The bundled
  portion is the metrics/encoding data pdf-lib imports for
  `StandardFonts.*` — attributed in the tarball notices.
- **`@pdf-lib/upng` 1.0.1 (MIT, © 2017 Photopea)** is a pure-JavaScript
  PNG encoder/decoder — **no binary assets** in the package. pdf-lib uses
  it when embedding PNG images (used by 0.2.0 `imagesToPdf`), and the module
  is in pdf-lib's import closure and ships attributed.
- **`pako` 1.0.11** — compression JS only, no assets; dual `(MIT AND
  Zlib)` obligations reproduced in full in the shipped notices.
- Net: the bundle carries **zero binary font/image assets**. The only
  data-like payloads are the standard-font metrics JSON (MIT) and code.

Known engine limitations carried honestly (README "Limits and honesty"):
pdf-lib cannot decrypt encrypted PDFs — encryption is detected
**structurally**: pdf-lib parses the trailer, finds `/Encrypt`, and raises
its own error, mapped to `ENCRYPTED_INPUT` (an encrypted file too damaged
to reach the trailer surfaces as `MALFORMED_INPUT`); it parses fully in
memory (input byte caps are the allocation bound); the load passes
`updateMetadata:false` so inspection reports the document's ORIGINAL
metadata — `save()` does not restamp (verified in pdf-lib 1.17.1 source);
documents created by the mutating operations carry pdf-lib's creation
stamp, as any generated PDF would.

### `@leviro/toolkit-data` — js-yaml closure + fast-xml-parser closure

Ten packages (declared in `devDependencies` and `tsup`-inlined via
`noExternal`, so consumers have zero external third-party runtime installs
while the SBOM classifies the inlined closure as `runtime` and
`packages/data/THIRD_PARTY_NOTICES.md` ships in the tarball). All license
files read from the installed versions, not npm metadata. (The SBOM's runtime
closure confirms the set: js-yaml + argparse, fast-xml-parser + its
seven-package closure.)

| Package                   | Version | Direct/Transitive                     | Classification | SPDX    | Verified license source                                                                                                                                                                                                                                                                                           |
| ------------------------- | ------- | ------------------------------------- | -------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `js-yaml`                 | 5.6.1   | direct                                | runtime        | MIT     | `node_modules/.pnpm/js-yaml@5.6.1/.../LICENSE` — "(The MIT License) Copyright (C) 2011-2015 by Vitaly Puzrin"                                                                                                                                                                                                     |
| `argparse`                | 3.0.5   | transitive (js-yaml)                  | runtime        | PSF-2.0 | `node_modules/.pnpm/argparse@3.0.5/.../LICENSE` — full "PYTHON SOFTWARE FOUNDATION LICENSE VERSION 2" text. package.json declares legacy alias `Python-2.0` (same license, old SPDX name).                                                                                                                        |
| `fast-xml-parser`         | 5.12.1  | direct                                | runtime        | MIT     | `.../fast-xml-parser@5.12.1/.../LICENSE` — "Copyright (c) 2017 Amit Kumar Gupta"                                                                                                                                                                                                                                  |
| `strnum`                  | 2.5.1   | transitive (fast-xml-parser)          | runtime        | MIT     | LICENSE file present — "MIT License", Amit Gupta                                                                                                                                                                                                                                                                  |
| `anynum`                  | 1.0.1   | transitive (strnum → fast-xml-parser) | runtime        | MIT     | LICENSE file present — "Copyright (c) 2026 Natural Intelligence", Amit Gupta                                                                                                                                                                                                                                      |
| `is-unsafe`               | 2.0.3   | transitive (fast-xml-parser)          | runtime        | MIT     | LICENSE file present — "MIT License", Amit Gupta                                                                                                                                                                                                                                                                  |
| `xml-naming`              | 0.3.1   | transitive (fast-xml-parser)          | runtime        | MIT     | LICENSE file present — "MIT License", Amit Gupta                                                                                                                                                                                                                                                                  |
| `fast-xml-builder`        | 1.3.2   | transitive (fast-xml-parser)          | runtime        | MIT     | LICENSE file present — "MIT License", Amit Gupta                                                                                                                                                                                                                                                                  |
| `@nodable/entities`       | 3.1.0   | transitive (fast-xml-parser)          | runtime        | MIT     | **No LICENSE file in the npm package** — verified against upstream: tag `v3.1.0` (commit `b89ecb0d…`) root LICENSE is MIT "Copyright (c) 2026 Nodable"; all 7 published source files + package.json byte-identical to the tag (2026-12-23). Notice preserved in `THIRD_PARTY_NOTICES.md` + the data tarball copy. |
| `path-expression-matcher` | 1.6.2   | transitive (fast-xml-parser)          | runtime        | MIT     | LICENSE file present — "MIT License", Amit Gupta                                                                                                                                                                                                                                                                  |

#### js-yaml@5.6.1 — purpose & necessity

YAML parsing/serialization for the converter. The scope requires YAML with
the full resolution semantics: anchors/aliases, `<<` merge keys, timestamp→`Date`
resolution, `!!binary`, block/folded/literal scalars, multi-document. A
hand-rolled parser reaching that surface is 2000+ lines of spec with a long
tail of edge cases — exactly the "mature parser with real spec surface" case
in DEPENDENCY-POLICY §2.

**Alternatives evaluated (evidence, 2026-12-23):**

| Candidate                         | Verdict                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `yaml@2.9.1` (ISC, **zero deps**) | Rejected. Against the js-yaml 4.3.3 baseline: **11/16** corpus cases vs js-yaml-5.6.1-with-parity-schema **16/16**. Differences: timestamps stay strings (not `Date`), `<<` merge keys not applied by default (custom schema work required), `!!binary` yields Buffer vs js-yaml's Uint8Array (cosmetic). Bundle: esbuild-minified browser ESM of load/dump = **30.6 KB gzip** vs js-yaml **17.9 KB gzip**. Strengths acknowledged: zero transitive deps, native `maxAliasCount` alias-bomb guard (we enforce our own node budget regardless, because DAG expansion must be counted for the node budget anyway). |
| Hand-rolled YAML subset           | Rejected. Would not cover merge keys, tag resolution, or the block-scalar chomping rules js-yaml users rely on; differential-testing a new parser against js-yaml is more work than shipping js-yaml.                                                                                                                                                                                                                                                                                                                                                                                                            |
| js-yaml `4.3.3`                   | Rejected in favor of 5.6.1. Both are security-patched (GHSA-5p4m-2wfm-xmqj and GHSA-2883-xcg3-v3hh affect `<4.3.2`); 5.6.1 is the actively maintained line (latest, updated 2026-12-19) while 4.x is tagged legacy. Resolution parity verified byte-identical on a 16-case corpus with `CORE_SCHEMA.withTags(mergeTag, timestampTag, binaryTag, omapTag, pairsTag)`.                                                                                                                                                                                                                                             |

**Version choice vs the planning pack:** QUALITY-SECURITY.md targeted
`js-yaml@^4.3.3` (written 2026-12-22, when 4.3.3 was the patched line).
5.6.1 satisfies the same intent (patched, maintained, MIT) with better
evidence; the deviation is recorded here.

**Redistribution obligations:** MIT notice retained in
`THIRD_PARTY_NOTICES.md`.

**Security:** GHSA-5p4m-2wfm-xmqj (high, quadratic `!!omap` CPU, `>=4.0.0
<4.3.1`) and GHSA-2883-xcg3-v3hh (high, merge-key CPU cap bypass, `>=4.0.0
<4.3.2`) — both outside 5.6.1's range. `npm audit` at 5.6.1: 0 vulnerabilities.

**Status: Approved.**

#### argparse@3.0.5 — purpose & necessity

Unavoidable js-yaml dependency (js-yaml 5.x declares `argparse: ^3.0.3`;
4.3.3 declared `^2.0.1` — same license either way). Not independently
replaceable without forking js-yaml.

**PSF-2.0 compliance (LICENSE-POLICY §3.2):** full license text and PSF
copyright notice reproduced in `THIRD_PARTY_NOTICES.md`; argparse bundled
verbatim (tsup inlines the unmodified installed package); no PSF marks or
names used in Leviro endorsement materials; no modification. Commercial use,
modification, redistribution, and proprietary embedding all permitted by the
BSD-3-class terms.

**Security:** no advisories; `npm audit` clean.

**Status: Approved (PSF-2.0 admitted to the allowlist with the §3.2
obligations met).**

#### fast-xml-parser@5.12.1 — purpose & necessity

XML parsing/building for the converter (`ignoreAttributes: false`,
`attributeNamePrefix: '@_'`, `format: true` builder). DTD entity handling, CDATA, attribute parsing, and the builder's
repeated-element/attribute serialization are the non-trivial surface.

**Alternatives evaluated:** hand-rolled XML subset (~400 lines for
elements/attributes/text, but no DTD entity expansion — which is the actual
attack surface we must defend — and no track record); `sax` (MIT, event-level,
we'd rebuild the object model anyway); `@rgrove/parse-xml` (MIT, stale).
Rejected for the reasons above.

**Version choice vs the planning pack:** QUALITY-SECURITY.md targeted
`fast-xml-parser@^5.12.1` — met exactly. GHSA-474x-hrwr-fgx4 (quadratic
scanner DoS, `<=5.11.2`) and GHSA-7cfw-w2rf-f3jc (moderate, `<=5.12.0`) are
patched at 5.12.1. `npm audit`: 0 vulnerabilities.

**Toolkit hardening on top (defense-by-default, not delegated to the lib):**
`processEntities: false` + our own bounded entity expander (definition cap,
expansion-byte budget, cycle detection) — the lib's native entity expansion
is unbounded and is the billion-laughs vector.

**Redistribution obligations:** MIT notice retained (all eight
Solothought/Amit Gupta packages share one attribution block).

**Status: Approved.**

#### fast-xml-parser transitive closure

`strnum` (+ its `anynum`), `is-unsafe`, `xml-naming`, `fast-xml-builder`,
`@nodable/entities`, `path-expression-matcher` — all MIT, all authored by
Amit Gupta (solothought.com / Natural Intelligence), all bundled verbatim by
tsup into the published entries.
No advisories on any. `@nodable/entities` ships no LICENSE file in its npm
package; its license was verified against the exact upstream source on
2026-12-23 (tag `v3.1.0`, commit `b89ecb0d…`: root LICENSE = MIT "Copyright
(c) 2026 Nodable", published source byte-identical — see §1 table row), and
the notice ships in `THIRD_PARTY_NOTICES.md` and in the data package's own
tarball copy. No replaceability concern: they are fast-xml-parser's
own modules; swapping them means swapping fast-xml-parser.

**Status: Approved.**

### `@leviro/toolkit-audio` & `@leviro/toolkit-video` — engine-injected FFmpeg (zero bundled engine)

Runtime dependencies: `@leviro/toolkit-core` only (workspace). **No FFmpeg
binary, no WASM core, and no encoder library ships with or installs
alongside either package** — the builders are pure argv producers and the
runners are injected.

| Package          | Version | Role                                     | SPDX | Verified license source                                                                                                      |
| ---------------- | ------- | ---------------------------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------- |
| `@ffmpeg/ffmpeg` | 0.12.15 | OPTIONAL peer of toolkit-video (browser) | MIT  | `node_modules/.pnpm/@ffmpeg+ffmpeg@0.12.15/.../package.json` declares MIT; the package is the JS orchestration wrapper only. |
| `@ffmpeg/types`  | 0.12.4  | transitive (@ffmpeg/ffmpeg peer)         | MIT  | As declared in the installed package.                                                                                        |

**The load-bearing distinction:** `@ffmpeg/ffmpeg` (MIT) is the wrapper; the
WASM **core** (`@ffmpeg/core`, GPL-2.0-or-later, or `ffmpeg-static`,
GPL-3.0) is a SEPARATE package the consumer must self-host and license on
their own. The toolkit never depends on, bundles, downloads, or references a
GPL core — `createBrowserFfmpegRunner` takes a caller-constructed instance
pointed at the caller's self-hosted core URLs, and `createNodeFfmpegRunner`
takes a caller-supplied binary path. The peer range `>=0.12 <0.13` excludes
future majors; the wrapper's API surface (load/writeFile/exec/readFile/
terminate) is stable within 0.12.x.

Security: `pnpm audit --audit-level=high` clean (2026-12-23). The node
runner spawns with `shell: false` and runner-generated file names; the
browser wrapper never imports the peer (structural interface), so installing
toolkit-video alone pulls no engine of any license.

### `@leviro/toolkit-documents` — pdf-lib closure (external) + fontkit + fflate

Three direct runtime dependencies; unlike toolkit-pdf and toolkit-data,
`dist` explicitly keeps them **external** in `packages/documents/tsup.config.ts`
(installed alongside the package, not inlined into the bundle, verified
against built `dist` and clean packed tarball installs). Notices still ship
in the tarball (`packages/documents/THIRD_PARTY_NOTICES.md`, asserted by
`scripts/pack-compliance.mjs`). Versions read from the installed packages:

| Package                   | Version | Direct/Transitive                      | SPDX         | Verified license source                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------- | ------- | -------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pdf-lib`                 | 1.17.1  | direct                                 | MIT          | Same installed package and LICENSE.md as the toolkit-pdf closure above.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `@pdf-lib/fontkit`        | 1.1.1   | direct                                 | MIT          | Upstream `https://github.com/foliojs/fontkit` `LICENSE` is `MIT License Copyright (c) 2014-present Devon Govett`. Published from verified GitHub fork `https://github.com/Hopding/fontkit` (initial release commit `873b05d23aecb9f0142fc3ebda593fd2a7d81c17`, 2018-12-19); `package.json` declares `"license": "MIT"`, author `Andrew Dillon`, contributor `Devon Govett`, and `README.md` links MIT. Neither the 25-file / 4,299,890-byte tarball nor `Hopding/fontkit` carries a root `LICENSE` file (`GitHub license: null`) and `dist` bundles are not byte-compared against a `v1.1.1` tag; no fork copyright line is fabricated. Pinned exact hashes: sha256 `6dd0ae9209fce419b2ed76c97166863167b4df56d75fbe3c7f1d1e6e49c85867`, integrity `sha512-KjMd7grNapIWS/Dm0gvfHEilSyAmeLvrEGVcqLGi0VYebuqqzTbgF29efCx7tvx+IEbG3zQciRSWl3GkUSvjZg==`, npm shasum `f18473892b65e3253eb73f4569785abd2c03b1e0`. Embedded notices in `dist` bundles: `@pdf-lib/brotli` (`Copyright 2013 Google Inc. All Rights Reserved.`, Apache-2.0), `base64-arraybuffer` (`Copyright (c) 2012 Niklas von Hertzen`, MIT), Node `string_decoder` (`Copyright Joyent, Inc. and other Node contributors.`, MIT). |
| `fflate`                  | 0.8.4   | direct                                 | MIT          | LICENSE present — "Copyright (c) 2026 Arjun Barrett". Chosen over exceljs/unzipper precisely to stay on an unadvisored, zero-transitive-dependency ZIP implementation.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `@pdf-lib/standard-fonts` | 1.0.0   | transitive (pdf-lib)                   | MIT          | As per the toolkit-pdf closure table above.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `@pdf-lib/upng`           | 1.0.1   | transitive (pdf-lib)                   | MIT          | As per the toolkit-pdf closure table above.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `pako`                    | 1.0.11  | transitive (pdf-lib, @pdf-lib/fontkit) | MIT AND Zlib | As per the toolkit-pdf closure table above; both license texts + both attributions ship in the documents notices.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `tslib`                   | 1.14.1  | transitive (pdf-lib closure)           | 0BSD         | As per the toolkit-pdf closure table above.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

Font audit: **no font ships with this package.** `generatePdfText` takes
caller-provided TTF bytes (conservative default recorded in DECISIONS). The
Tajawal faces under `packages/documents/test/fixtures/` are SIL OFL-1.1 test
fixtures with their `OFL.txt` beside them, excluded from the published
tarball by the package `files` list — verified against `pnpm pack` output, not
assumed. The embedding path is ink-verified; this
package reproduces it (fontkit shaping, logical-order drawing,
`subset: true`) without redistributing the typeface.

Security: `pnpm audit --audit-level=high` clean on the closure (re-run at the
documents gate). fflate was selected over `unzipper` (exceljs's transitive
dependency) after the Zip Slip advisory class made unzipper unacceptable.

**Status: Approved.**

### `@leviro/toolkit-image` — zero runtime deps; `sharp` optional peer (BANNED binaries)

Runtime dependencies: `@leviro/toolkit-core` only (workspace). The root
entry bundles no engine.

| Package | Version | Role                                  | SPDX       | Verified license source                                                    |
| ------- | ------- | ------------------------------------- | ---------- | -------------------------------------------------------------------------- |
| `sharp` | 0.35.6  | OPTIONAL peer of `/node-sharp` (Node) | Apache-2.0 | Installed `package.json` (peer range `^0.35.6` declared, never installed). |

**The load-bearing fact:** `sharp` itself is Apache-2.0, but it pulls
`@img/sharp-libvips-*`, whose prebuilt binaries are **LGPL-3.0-or-later —
banned by the license gate** (verified: adding sharp as a devDependency
fails `license-check.mjs` with "banned license LGPL-3.0-or-later", and the
gate was NOT weakened). Therefore:

- root `.npmrc` sets `auto-install-peers=false`, so pnpm never installs the
  peer into this repo's graph — the lockfile contains no libvips binaries;
- `packages/image/test/node-sharp.spec.ts` skips its real-engine test when
  sharp is absent (CI always skips it — stated, not hidden);
- **real-engine evidence exists anyway**: a one-off verification ran the
  built `/node-sharp` against sharp@0.35.6 installed OUTSIDE the repo
  (2026-12-23, Node 24): EXIF-bearing JPEG metadata round-trip (64×48,
  orientation, exif blob), a real 64×48→32×24 resize, and pixel-limit
  enforcement (`limitInputPixels: 100` against a 3072-px decode → typed
  `PIXEL_LIMIT_EXCEEDED` from sharp's own message). The script lives outside
  the repo by necessity; the skipped-test design is the standing guard.
- a consumer who installs `sharp` satisfies the LGPL obligations for the
  binaries they download; this MIT package never ships or links them.
### `@leviro/toolkit-utils` — zero runtime deps; `qrcode` + `adhan` optional peers

Runtime dependencies: `@leviro/toolkit-core` only (workspace).

| Package  | Version | Role                                        | SPDX | Verified license source                                    |
| -------- | ------- | ------------------------------------------- | ---- | ---------------------------------------------------------- |
| `qrcode` | 1.5.4   | OPTIONAL peer of `/qr` (+ devDep for tests) | MIT  | Installed `package.json` (MIT); no bundled fonts/binaries. |
| `adhan`  | 4.4.4   | OPTIONAL peer of `/prayer-times` (+ devDep) | MIT  | Installed `package.json` (MIT).                            |

Both are MIT with no copyleft obligations and no transitive runtime
dependencies beyond each other's declared deps (verified in the installed
tree). Unlike `sharp` (image package), neither pulls banned binaries, so
they MAY sit in devDependencies and the real-engine tests DO run in this
repo (159/159, zero skips). Root `.npmrc` `auto-install-peers=false` still
applies so a consumer's install of toolkit-utils alone pulls no engine.

`pnpm audit --audit-level=high` clean (2026-12-23).

**Status: Approved.**

## 2. Development dependencies (not redistributed)

Dev-only tooling; none ships in a runtime bundle. Audited via
`pnpm licenses list --json` (full closure, 171 packages at audit time);
top-level tools:

| Package                                       | Version     | SPDX              | Notes                                                                                        |
| --------------------------------------------- | ----------- | ----------------- | -------------------------------------------------------------------------------------------- |
| `@biomejs/biome`                              | 2.6.11      | MIT OR Apache-2.0 | Apache-2.0 elected (recorded)                                                                |
| `typescript`                                  | 5.9.x       | Apache-2.0        |                                                                                              |
| `vitest`                                      | 4.x         | MIT               |                                                                                              |
| `tsup`                                        | 9.x         | MIT               | Non-distributed build tool in private root `dependencies` (classified `development` in SBOM) |
| `esbuild`                                     | 0.28.2      | MIT               |                                                                                              |
| `playwright`                                  | 1.66.x      | Apache-2.0        | Browser smoke tests                                                                          |
| `publint`                                     | 0.3.x       | MIT               |                                                                                              |
| `@arethetypeswrong/cli`                       | 0.18.6      | MIT               |                                                                                              |
| `size-limit` / `@size-limit/preset-small-lib` | 12.x / 14.x | MIT               |                                                                                              |
| `@changesets/cli`                             | 3.2.0       | MIT               |                                                                                              |
| `@types/node`                                 | 26.x        | MIT               |                                                                                              |
| `pdfjs-dist`                                  | 6.5.438     | Apache-2.0        | Optional peer + devDep for real-engine pdf tests; not bundled                                |
| `@napi-rs/canvas` (platform pkgs)             | 1.2.1       | MIT               | Optional dependency of pdfjs-dist (resolved for its Node tests)                              |

All on the allowlist. The dev closure also contains `js-yaml@3.15.3` and
`argparse@1.0.10` (publint/attw chain) — same licenses (MIT / PSF-2.0),
dev-only, no advisories at those versions within the audited set.

**Status: Approved.**

## 3. Explicitly rejected / prohibited (standing)

| Package                            | License              | Reason                                                                                                                                                                                                                                                                                          |
| ---------------------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@ffmpeg/core`                     | GPL-2.0-or-later     | Copyleft. Consumer-injected only (PD-04).                                                                                                                                                                                                                                                       |
| `ffmpeg-static`                    | GPL-3.0-or-later     | Copyleft + stale binary.                                                                                                                                                                                                                                                                        |
| `mupdf`                            | AGPL-3.0-or-later    | Strong network copyleft. Permanently out.                                                                                                                                                                                                                                                       |
| `crypto-js@4.2.0`                  | MIT but **archived** | Replacement trigger (PD-06): WebCrypto + pure-TS MD5.                                                                                                                                                                                                                                           |
| `papaparse` / `csv-parse` / `papa` | MIT                  | Not adopted: a hand-rolled CSV state machine (~40 lines) needs no dependency (DEPENDENCY-POLICY §2).                                                                                                                                                                                            |
| `exceljs`                          | MIT                  | **Rejected for `@leviro/toolkit-documents`** (final, 2026-12-23): transitive `unzipper` carries a Zip Slip advisory class and the package adds ~1.5 MB. Replaced by `fflate` + a minimal OOXML reader/writer behind the core `assertOfficeArchive` guards — the fallback the plan pre-approved. |

## 4. Standing re-audit triggers

- New high+ advisory on any resolved version → re-audit, patch or swap.
- Upstream archived/unmaintained → replacement evaluation (PD-06 pattern).
- License change upstream → re-verify files, update this record.
- New package adopted → full §1-style record before merge.
