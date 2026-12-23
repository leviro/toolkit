# License Policy

License rules for dependencies, bundled code, and assets in the Leviro
Toolkit. The machine-enforced allowlist lives in `scripts/license-check.mjs`;
this document is the rationale and the process.

## 1. Approved licenses

| SPDX ID         | Notes                                                                                                                                                                                                                                                                         |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MIT`           |                                                                                                                                                                                                                                                                               |
| `Apache-2.0`    | Preserve NOTICE file when redistributing (§3).                                                                                                                                                                                                                                |
| `BSD-2-Clause`  |                                                                                                                                                                                                                                                                               |
| `BSD-3-Clause`  |                                                                                                                                                                                                                                                                               |
| `ISC`           |                                                                                                                                                                                                                                                                               |
| `0BSD`          |                                                                                                                                                                                                                                                                               |
| `PSF-2.0`       | Python Software Foundation License v2 (BSD-3-class). Conditionally approved: the redistribution obligations in §3.2 must be met — full license text and copyright notice reproduced in `THIRD_PARTY_NOTICES.md`. Currently admitted via `argparse` (transitive of `js-yaml`). |
| `BlueOak-1.0.0` | ISC-class; admitted for transitive dev tooling (lru-cache).                                                                                                                                                                                                                   |
| `MPL-2.0`       | File-level copyleft; admitted only where no modified file is redistributed in a way that triggers source disclosure (current tree: dev tooling only).                                                                                                                         |

### Dual-licence elections (explicit, recorded)

| Declaration               | Election   | Where                                                          |
| ------------------------- | ---------- | -------------------------------------------------------------- |
| `MIT OR Apache-2.0`       | Apache-2.0 | `@biomejs/biome` (dev)                                         |
| `MIT OR GPL-3.0-or-later` | MIT        | `jszip` (not currently in tree; election recorded for Phase 2) |
| `MPL-2.0 OR Apache-2.0`   | Apache-2.0 | `dompurify` (Phase 2 `/sanitize` peer)                         |

### Font assets only

`OFL-1.1` — SIL Open Font License, for the Tajawal font bytes in
`@leviro/toolkit-documents/fonts-tajawal` (Phase 2). Fonts are never
relicensed as MIT; they ship with `OFL.txt` and `NOTICE`.

### Anything else

Requires **explicit owner approval**, recorded as an entry in
`docs/DEPENDENCY-AUDIT.md` with the full evaluation checklist
(DEPENDENCY-POLICY §3). No silent allowlist widening.

## 2. Rejected by default

- `GPL-*`, `LGPL-*`, `AGPL-*` — copyleft. Hard-banned in the gate regex
  (`/^GPL/`, `/^LGPL/`, `/AGPL/`). FFmpeg engines stay consumer-injected
  (PD-04); `mupdf` (AGPL) is permanently out.
- `SSPL` — hard-banned.
- `BUSL` / `BSL` / `Business Source License` — time-delayed open source is
  not open source for our purposes; rejected by default.
- `CC-BY-NC-*` — non-commercial; incompatible with a toolkit embedded in
  commercial products (Toolbay, Levix).
- `CC-BY-*` (attribution-only, no share) — accepted only for data assets
  with owner approval; never for code.
- `UNLICENSED`, missing license field, `SEE LICENSE IN <file>` pointing at a
  non-permissive file, or any license the gate cannot classify — **rejected
  by default** (the gate fails closed).

## 3. Obligations we must meet when redistributing

### 3.1 General (MIT/BSD/ISC/0BSD)

Reproduce the copyright notice and permission notice in source and binary
forms. Satisfied by `THIRD_PARTY_NOTICES.md` at the repository root, which
ships inside every published tarball that has third-party code in its bundle.

### 3.2 PSF-2.0 (argparse)

BSD-3-class obligations, verified against the installed `argparse@3.0.5`
`LICENSE` file (full PSF-2.0 text):

1. Retain the copyright notice and this license text in source redistributions
   and reproduce it in documentation/materials for binary distributions.
2. Do not remove or alter the PSF copyright notice or disclaimer.
3. No endorsement: neither the Python name nor PSF's marks may be used to
   endorse derived products.

Compliance: `THIRD_PARTY_NOTICES.md` carries the PSF-2.0 notice block and
points at the full text; no PSF marks are used in Leviro materials; argparse
is unmodified (bundled verbatim by tsup from the installed package).

### 3.3 Apache-2.0

Preserve the LICENSE and any NOTICE file; state changes. Applies to dev-only
packages today (typescript, playwright) — none ship in a runtime bundle. If a
future runtime dep is Apache-2.0 (e.g. dompurify election), its NOTICE ships
in the package tarball.

### 3.4 Patents

Apache-2.0 carries an express patent grant + retaliation clause. MIT/BSD do
not; that residual risk is accepted for MIT-licensed deps (industry norm) and
recorded here. No dependency may add a separate patent-license demand.

## 4. Verification process (before adoption)

1. **Exact version, exact files.** Read the license file(s) inside the
   installed package (`node_modules/.pnpm/<name>@<version>/...`), not npm
   metadata. npm's `license` field is a claim; the file is the artifact.
   Flag mismatches (e.g. `argparse` declares `Python-2.0`, ships PSF-2.0
   text — legacy SPDX alias, same license).
2. **Full closure.** Direct + transitive + optional + bundled. A package
   without a LICENSE file (e.g. `@nodable/entities`) must be verified against
   its exact upstream source at the published tag (byte-compare the shipped
   files; read the upstream license) before the package.json declaration is
   carried in `THIRD_PARTY_NOTICES.md` — an unverifiable file-less package is
   rejected, never waved through. (`@nodable/entities@3.1.0`: verified
   2026-12-23 against tag `v3.1.0`, MIT "Copyright (c) 2026 Nodable",
   published source byte-identical.)
3. **Commercial use / modification / redistribution / proprietary-product
   compatibility** — all four must be permitted for use inside Toolbay and
   Levix (proprietary products consuming MIT toolkit packages).
4. **Bundled binaries, WASM, fonts, copied source** audited independently —
   they can carry different licenses than the npm package (FFmpeg cores,
   Tajawal OFL, pdf.worker).
5. **Security** — `npm audit` + GitHub Advisory DB at the resolved version.
6. **Necessity** — recorded per DEPENDENCY-POLICY §3.8.

## 5. Enforcement

- `scripts/license-check.mjs` — allowlist + ban regexes + fail-closed
  payload + lockfile coverage (every workspace importer's direct deps must
  appear in the audited set).
- `scripts/license-check.test.mjs` — gate behavior tests, including the
  PSF-2.0 admission and the BSL/unknown rejections.
- CI runs both on every push/PR (`.github/workflows/ci.yml`).
- `sbom/toolkit.cdx.json` records per-component SPDX for every package in
  the resolved tree; `pnpm sbom:check` fails CI on drift.
