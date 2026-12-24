# Third-Party Notices

Leviro Toolkit — Copyright 2026 Abdelrhman Diab.

This file is the redistribution-notice record for third-party code bundled
into or depended upon by Leviro Toolkit packages (see
`docs/LICENSE-POLICY.md` §3). It ships in the repository root, and all three
packages carrying bundled or direct third-party code — `@leviro/toolkit-data`,
`@leviro/toolkit-pdf`, and `@leviro/toolkit-documents` — additionally ship
self-contained copies inside their published tarballs (`THIRD_PARTY_NOTICES.md`,
asserted by `scripts/pack-compliance.mjs`). Licenses were verified against the
license files and upstream provenance of the exact installed versions recorded
in `docs/DEPENDENCY-AUDIT.md`; `@nodable/entities` was verified against its
exact upstream source at tag `v3.1.0`, and `@pdf-lib/fontkit@1.1.1` was
verified against upstream `foliojs/fontkit` and `Hopding/fontkit` fork
provenance.

---

## js-yaml 5.6.1 — MIT

Bundled (tsup-inlined) into `@leviro/toolkit-data` (`/yaml` and root entry).

```
(The MIT License)

Copyright (C) 2011-2015 by Vitaly Puzrin

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
'Software'), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED 'AS IS', WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

Upstream: https://github.com/nodeca/js-yaml

## argparse 3.0.5 — PSF-2.0 (Python Software Foundation License, Version 2)

Bundled (transitive of js-yaml) into `@leviro/toolkit-data`. Unmodified.

PSF-2.0 is a BSD-3-class permissive license. Obligations met as follows
(docs/LICENSE-POLICY.md §3.2):

1. This notice block reproduces the PSF copyright notice and license
   identification; the full license text is available upstream and in the
   installed package (`node_modules/argparse/LICENSE`).
2. The PSF copyright notice is retained unaltered.
3. No endorsement: Leviro products do not use the Python name, PSF marks,
   or copyright to endorse or promote derived products.

```
PYTHON SOFTWARE FOUNDATION LICENSE VERSION 2

1. This LICENSE AGREEMENT is between the Python Software Foundation
("PSF"), and the Individual or Organization ("Licensee") accessing and
otherwise using this software ("Python") in source or binary form and
its associated documentation.

2. Subject to the terms and conditions of this License Agreement, PSF hereby
grants Licensee a nonexclusive, royalty-free, world-wide license to reproduce,
analyze, test, perform and/or display publicly, prepare derivative works,
distribute, and otherwise use Python alone or in any derivative version,
provided, however, that PSF's License Agreement and PSF's notice of copyright,
i.e., "Copyright (c) 2001, 2002, 2003, 2004, 2005, 2006, 2007, 2008, 2009, 2010,
2011, 2012, 2013, 2014, 2015, 2016, 2017, 2018, 2019 Python Software Foundation;
All Rights Reserved" are retained in Python alone or in any derivative version
prepared by Licensee.

3. In the event Licensee prepares a derivative work that is based on
or incorporates Python or any part thereof, and wants to make
the derivative work available to others as provided herein, then
Licensee hereby agrees to include in any such work a brief summary of
the changes made to Python.

4. PSF is making Python available to Licensee on an "AS IS"
basis.  PSF MAKES NO REPRESENTATIONS OR WARRANTIES, EXPRESS OR
IMPLIED.  BY WAY OF EXAMPLE, BUT NOT LIMITATION, PSF MAKES NO AND
DISCLAIMS ANY REPRESENTATION OR WARRANTY OF MERCHANTABILITY OR FITNESS
FOR ANY PARTICULAR PURPOSE OR THAT THE USE OF PYTHON WILL NOT
INFRINGE ANY THIRD PARTY RIGHTS.

5. PSF SHALL NOT BE LIABLE TO LICENSEE OR ANY OTHER USERS OF PYTHON
FOR ANY INCIDENTAL, SPECIAL, OR CONSEQUENTIAL DAMAGES OR LOSS AS
A RESULT OF MODIFYING, DISTRIBUTING, OR OTHERWISE USING PYTHON,
OR ANY DERIVATIVE THEREOF, EVEN IF ADVISED OF THE POSSIBILITY THEREOF.

6. This License Agreement will automatically terminate upon a material
breach of its terms and conditions.

7. Nothing in this License Agreement shall be deemed to create any
relationship of agency, partnership, or joint venture between PSF and
Licensee.  This License Agreement does not grant permission to use PSF
trademarks or trade name in a trademark sense to endorse or promote
products or services of Licensee, or any third party.

8. By copying, installing or otherwise using Python, Licensee
agrees to be bound by the terms and conditions of this License
Agreement.
```

Upstream: https://github.com/nodeca/argparse

## fast-xml-parser 5.12.1 and its closure — MIT

Bundled (tsup-inlined) into `@leviro/toolkit-data` (`/xml` and root entry).
All components unmodified. Exact attribution per installed LICENSE file:

| Package                   | Version | Copyright (installed LICENSE)                    |
| ------------------------- | ------- | ------------------------------------------------ |
| `fast-xml-parser`         | 5.12.1  | Copyright (c) 2017 Amit Kumar Gupta              |
| `fast-xml-builder`        | 1.3.2   | Copyright (c) 2026 Natural Intelligence          |
| `strnum`                  | 2.5.1   | Copyright (c) 2021 Natural Intelligence          |
| `anynum`                  | 1.0.1   | Copyright (c) 2026 Natural Intelligence          |
| `is-unsafe`               | 2.0.3   | Copyright (c) 2026 Natural Intelligence          |
| `xml-naming`              | 0.3.1   | Copyright (c) 2026 Natural Intelligence          |
| `path-expression-matcher` | 1.6.2   | Copyright (c) 2024 (name not stated in file)     |
| `@nodable/entities`       | 3.1.0   | Copyright (c) 2026 Nodable (upstream, see below) |

```
MIT License

Copyright (c) 2017 Amit Kumar Gupta

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

Note on `@nodable/entities@3.1.0`: the published npm package ships **no
LICENSE file** (`files: ["src", "README.md"]`). Verified 2026-12-23 against
the exact upstream source — https://github.com/nodable/val-parsers tag
`v3.1.0` (commit `b89ecb0d419969e2989b74c5304bc9b66931727e`): all seven
published source files and `package.json` are byte-identical to the tag, and
the upstream repository-root `LICENSE` at that tag is the MIT license above,
"Copyright (c) 2026 Nodable". The published `package.json` declares
`"license": "MIT"` (author "Amit Gupta", the same maintainer as the rest of
the closure). The license is identified; the upstream copyright notice is
preserved here and in `packages/data/THIRD_PARTY_NOTICES.md`. This is not an
unidentified-license approval.

Upstream: https://github.com/NaturalIntelligence/fast-xml-parser

## pdf-lib 1.17.1 and its closure — MIT / 0BSD

Bundled (tsup-inlined) into `@leviro/toolkit-pdf` (root entry). All
components unmodified. Exact attribution per installed LICENSE file:

| Package                   | Version | License      | Copyright (installed LICENSE)                                                                                                                                                                                                                                                                                                                             |
| ------------------------- | ------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pdf-lib`                 | 1.17.1  | MIT          | Copyright (c) 2019 Andrew Dillon                                                                                                                                                                                                                                                                                                                          |
| `@pdf-lib/standard-fonts` | 1.0.0   | MIT          | Copyright (c) 2018 Andrew Dillon                                                                                                                                                                                                                                                                                                                          |
| `@pdf-lib/upng`           | 1.0.1   | MIT          | Copyright (c) 2017 Photopea                                                                                                                                                                                                                                                                                                                               |
| `pako`                    | 1.0.11  | MIT and Zlib | Copyright (C) 2014-2017 by Vitaly Puzrin and Andrei Tuputcyn; underlying zlib work Copyright (C) 1995-2017 Jean-loup Gailly and Mark Adler (package.json declares `(MIT AND Zlib)`; BOTH license texts + both copyright attributions ship in `packages/pdf/THIRD_PARTY_NOTICES.md` — the MIT grant and the full Zlib license with its three restrictions) |
| `tslib`                   | 1.14.1  | 0BSD         | Copyright (c) Microsoft Corporation                                                                                                                                                                                                                                                                                                                       |

`@leviro/toolkit-pdf` ships a self-contained copy of these notices at
`packages/pdf/THIRD_PARTY_NOTICES.md` (in the published tarball, asserted
by `pnpm test:compliance`). Engine-selection rationale (pdf-lib vs
mupdf vs pdfjs-dist): `docs/DEPENDENCY-AUDIT.md` §1.

## `@leviro/toolkit-documents` dependencies — MIT / 0BSD / Apache-2.0 (embedded)

`@leviro/toolkit-documents` keeps `pdf-lib` 1.17.1 (and its closure above),
`@pdf-lib/fontkit` 1.1.1, and `fflate` 0.8.4 (MIT, Copyright (c) 2026 Arjun
Barrett) **external** in `dist` (installed alongside the package). The full
attribution table, both `pako` license texts (`MIT` and `Zlib`), and the
verified `@pdf-lib/fontkit@1.1.1` upstream/fork provenance and embedded
notices ship in `packages/documents/THIRD_PARTY_NOTICES.md` (asserted by
`pnpm test:compliance`):

- **`@pdf-lib/fontkit@1.1.1` provenance:** Fork of
  `https://github.com/foliojs/fontkit` (`LICENSE`: MIT License, `Copyright (c)
  2014-present Devon Govett`), published from
  `https://github.com/Hopding/fontkit` (initial release commit
  `873b05d23aecb9f0142fc3ebda593fd2a7d81c17`, 2018-12-19; `package.json`
  declares `"license": "MIT"`, author `Andrew Dillon`, contributor `Devon
  Govett`; `README.md` links MIT; neither the 25-file / 4,299,890-byte
  npm tarball nor the fork repo carries a standalone `LICENSE` file, and the
  compiled `dist` bundles are not byte-compared against a `v1.1.1` tag).
  Pinned exact artifact hashes: sha256
  `6dd0ae9209fce419b2ed76c97166863167b4df56d75fbe3c7f1d1e6e49c85867`, lockfile
  integrity
  `sha512-KjMd7grNapIWS/Dm0gvfHEilSyAmeLvrEGVcqLGi0VYebuqqzTbgF29efCx7tvx+IEbG3zQciRSWl3GkUSvjZg==`,
  npm registry shasum `f18473892b65e3253eb73f4569785abd2c03b1e0`.
- **Embedded third-party notices inside `@pdf-lib/fontkit` `dist` bundles:**
  `@pdf-lib/brotli` (`Copyright 2013 Google Inc. All Rights Reserved.`,
  Apache License, Version 2.0), `base64-arraybuffer` (`Copyright (c) 2012
  Niklas von Hertzen`, MIT), and Node `string_decoder` (`Copyright Joyent,
  Inc. and other Node contributors.`, MIT).

No font files ship with any package. `generatePdfText` takes caller-provided
TTF bytes; the Tajawal faces under `packages/documents/test/fixtures/` are
test fixtures only (SIL OFL-1.1, `OFL.txt` beside them, excluded from the
published tarball via the package `files` list) and are never redistributed.

## Optional peers — not bundled, not installed by default

- `pdfjs-dist` 6.5.438 (Apache-2.0) — optional peer of
  `@leviro/toolkit-pdf` `/browser-render` and `/text-extract` only. Lazy
  dynamic import, never inlined into any `dist` bundle or shipped in the
  tarball; the installed package carries the full Apache License 2.0 text at
  its package root (no separate top-level NOTICE file; `cmaps/`, `iccs/`,
  `wasm/` carry their own license files). Its optional dependency
  `@napi-rs/canvas` (MIT, Copyright (c) 2020 lynweklm@gmail.com; platform
  binary packages declare MIT with the parent LICENSE) is likewise never
  declared or bundled by the toolkit. A consumer who opts in installs both
  and their license files travel with that installation.
- `sharp` (Apache-2.0) — optional peer of `@leviro/toolkit-image`
  `/node-sharp`; its LGPL-3.0-or-later libvips binaries are never installed
  or bundled by any package here.
- `qrcode` (MIT) and `adhan` (MIT) — optional peers of `@leviro/toolkit-utils`
  `/qr` and `/prayer-times`; devDependencies for tests, never bundled.
- `marked` (MIT) and `turndown` (MIT) — optional peers of
  `@leviro/toolkit-text` `/markdown` and `/html-to-markdown`; never bundled.

## Future packages (recorded elections, not yet in the tree)

- dompurify ((MPL-2.0 OR Apache-2.0), Apache-2.0 elected) — optional peer,
  notices ship with its subpath.
- exceljs was EVALUATED AND REJECTED for the documents package: its
  transitive `unzipper` dependency carries a Zip Slip advisory and it adds
  ~1.5 MB; `fflate` + a minimal OOXML reader/writer with the core
  `assertOfficeArchive` guards replaces it (approved fallback,
  `docs/DECISIONS.md`).

No GPL, AGPL, LGPL, SSPL, BSL, or non-commercial-licensed code or binaries
are bundled or directly depended upon by any package in this repository.
