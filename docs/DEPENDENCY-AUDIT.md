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
| SPDX                       | MIT (own code, owner-relicensed per PROVENANCE.md gate G0-1)                                   |
| License source             | `LICENSE` at repo root                                                                         |
| Purpose/necessity          | Shared error contract (`ToolkitError`) + binary/ZIP guards. In-house; no external alternative. |
| Alternatives               | Duplicating the contract per package (breaks `instanceof` across packages — rejected, PD-01).  |
| Redistribution obligations | None beyond repo MIT license.                                                                  |
| Security findings          | None.                                                                                          |
| Status                     | **Approved**                                                                                   |

### `@leviro/toolkit-data` — js-yaml closure + fast-xml-parser closure

Ten packages. All license files read from the installed versions, not npm
metadata. (The SBOM's runtime closure confirms the set: js-yaml + argparse,
fast-xml-parser + its seven-package closure.)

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
Toolbay-parity semantics: anchors/aliases, `<<` merge keys, timestamp→`Date`
resolution, `!!binary`, block/folded/literal scalars, multi-document. A
hand-rolled parser reaching that surface is 2000+ lines of spec with a long
tail of edge cases — exactly the "mature parser with real spec surface" case
in DEPENDENCY-POLICY §2. Toolbay itself uses js-yaml (`DataConverter.tsx`
dynamic-imports it).

**Alternatives evaluated (evidence, 2026-12-23):**

| Candidate                                         | Verdict                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `yaml@2.9.1` (ISC, **zero deps**)                 | Rejected. Parity with Toolbay baseline (js-yaml 4.3.3): **11/16** corpus cases vs js-yaml-5.6.1-with-parity-schema **16/16**. Differences: timestamps stay strings (not `Date`), `<<` merge keys not applied by default (custom schema work required), `!!binary` yields Buffer vs js-yaml's Uint8Array (cosmetic). Bundle: esbuild-minified browser ESM of load/dump = **30.6 KB gzip** vs js-yaml **17.9 KB gzip**. Strengths acknowledged: zero transitive deps, native `maxAliasCount` alias-bomb guard (we enforce our own node budget regardless, because DAG expansion must be counted for the node budget anyway). |
| Hand-rolled YAML subset                           | Rejected. Would not cover merge keys, tag resolution, or the block-scalar chomping rules Toolbay users rely on; differential-testing a new parser against js-yaml is more work than shipping js-yaml.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| js-yaml `4.3.3` (Toolbay's line, `v4-legacy` tag) | Rejected in favor of 5.6.1. Both are security-patched (GHSA-5p4m-2wfm-xmqj and GHSA-2883-xcg3-v3hh affect `<4.3.2`); 5.6.1 is the actively maintained line (latest, updated 2026-12-19) while 4.x is tagged legacy. Resolution parity verified byte-identical on a 16-case corpus with `CORE_SCHEMA.withTags(mergeTag, timestampTag, binaryTag, omapTag, pairsTag)`.                                                                                                                                                                                                                                                       |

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

XML parsing/building for the converter with Toolbay's exact configuration
(`ignoreAttributes: false`, `attributeNamePrefix: '@_'`, `format: true`
builder). DTD entity handling, CDATA, attribute parsing, and the builder's
repeated-element/attribute serialization are the non-trivial surface. Toolbay
uses fast-xml-parser.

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

## 2. Development dependencies (not redistributed)

Dev-only tooling; none ships in a runtime bundle. Audited via
`pnpm licenses list --json` (full closure, 171 packages at audit time);
top-level tools:

| Package                                       | Version     | SPDX              | Notes                         |
| --------------------------------------------- | ----------- | ----------------- | ----------------------------- |
| `@biomejs/biome`                              | 2.6.11      | MIT OR Apache-2.0 | Apache-2.0 elected (recorded) |
| `typescript`                                  | 5.9.x       | Apache-2.0        |                               |
| `vitest`                                      | 4.x         | MIT               |                               |
| `tsup`                                        | 9.x         | MIT               |                               |
| `esbuild`                                     | 0.28.2      | MIT               |                               |
| `playwright`                                  | 1.66.x      | Apache-2.0        | Browser smoke tests           |
| `publint`                                     | 0.3.x       | MIT               |                               |
| `@arethetypeswrong/cli`                       | 0.18.6      | MIT               |                               |
| `size-limit` / `@size-limit/preset-small-lib` | 12.x / 14.x | MIT               |                               |
| `@changesets/cli`                             | 3.2.0       | MIT               |                               |
| `@types/node`                                 | 26.x        | MIT               |                               |

All on the allowlist. The dev closure also contains `js-yaml@3.15.3` and
`argparse@1.0.10` (publint/attw chain) — same licenses (MIT / PSF-2.0),
dev-only, no advisories at those versions within the audited set.

**Status: Approved.**

## 3. Explicitly rejected / prohibited (standing)

| Package                            | License              | Reason                                                                                                                                   |
| ---------------------------------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `@ffmpeg/core`                     | GPL-2.0-or-later     | Copyleft. Consumer-injected only (PD-04).                                                                                                |
| `ffmpeg-static`                    | GPL-3.0-or-later     | Copyleft + stale binary.                                                                                                                 |
| `mupdf`                            | AGPL-3.0-or-later    | Strong network copyleft. Permanently out.                                                                                                |
| `crypto-js@4.2.0`                  | MIT but **archived** | Replacement trigger (PD-06): WebCrypto + pure-TS MD5.                                                                                    |
| `papaparse` / `csv-parse` / `papa` | MIT                  | Not adopted: Toolbay's hand-rolled CSV state machine (~40 lines) is the parity reference and needs no dependency (DEPENDENCY-POLICY §2). |
| `exceljs`                          | MIT                  | Phase 2 `/spreadsheet` peer only; transitive `unzipper` Zip Slip advisory tracked in the planning pack.                                  |

## 4. Standing re-audit triggers

- New high+ advisory on any resolved version → re-audit, patch or swap.
- Upstream archived/unmaintained → replacement evaluation (PD-06 pattern).
- License change upstream → re-verify files, update this record.
- New package adopted → full §1-style record before merge.
