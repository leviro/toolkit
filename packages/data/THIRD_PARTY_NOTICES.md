# Third-Party Notices — @leviro/toolkit-data

Copyright 2026 Abdelrhman Diab. Licensed MIT (see `LICENSE`).

This file ships inside the published `@leviro/toolkit-data` tarball. It is
the redistribution-notice record for the third-party code that `tsup` inlines
into this package's `dist` entries (`js-yaml` and `fast-xml-parser` and their
closures are declared in `devDependencies` and bundled at build time, so
consumers do not install them separately at runtime), per
`docs/LICENSE-POLICY.md` §3 (the repository root additionally carries the
full record in `THIRD_PARTY_NOTICES.md`).

Licenses were verified against the license files of the exact installed
versions on 2026-12-23; `@nodable/entities` was additionally verified
against its exact upstream source at tag `v3.1.0`. Evidence:
`docs/DEPENDENCY-AUDIT.md` in the repository.

## Bundled components — exact attribution

| Package                   | Version | License | Copyright (per the installed license file)                           |
| ------------------------- | ------- | ------- | -------------------------------------------------------------------- |
| `js-yaml`                 | 5.6.1   | MIT     | Copyright (C) 2011-2015 by Vitaly Puzrin                             |
| `argparse`                | 3.0.5   | PSF-2.0 | Copyright (c) 2001–2019 Python Software Foundation (full text below) |
| `fast-xml-parser`         | 5.12.1  | MIT     | Copyright (c) 2017 Amit Kumar Gupta                                  |
| `fast-xml-builder`        | 1.3.2   | MIT     | Copyright (c) 2026 Natural Intelligence                              |
| `strnum`                  | 2.5.1   | MIT     | Copyright (c) 2021 Natural Intelligence                              |
| `anynum`                  | 1.0.1   | MIT     | Copyright (c) 2026 Natural Intelligence                              |
| `is-unsafe`               | 2.0.3   | MIT     | Copyright (c) 2026 Natural Intelligence                              |
| `xml-naming`              | 0.3.1   | MIT     | Copyright (c) 2026 Natural Intelligence                              |
| `path-expression-matcher` | 1.6.2   | MIT     | Copyright (c) 2024 (name not stated in the installed LICENSE file)   |
| `@nodable/entities`       | 3.1.0   | MIT     | Copyright (c) 2026 Nodable (upstream LICENSE; see note below)        |

All components are bundled unmodified. No GPL, AGPL, LGPL, SSPL, BUSL/BSL,
or non-commercial-licensed code is bundled by this package.

### `@nodable/entities@3.1.0` — verification note

The published npm package ships **no LICENSE file** (`files: ["src",
"README.md"]`). Verified 2026-12-23 against the exact upstream source:

- Upstream: https://github.com/nodable/val-parsers, tag `v3.1.0`
  (commit `b89ecb0d419969e2989b74c5304bc9b66931727e`).
- All seven published source files and `package.json` are **byte-identical**
  to the tag.
- The upstream repository-root `LICENSE` at that tag is the MIT license,
  "Copyright (c) 2026 Nodable", reproduced below.
- The published `package.json` declares `"license": "MIT"` with author
  "Amit Gupta (https://solothought.com)" — the same maintainer as the
  fast-xml-parser closure.

The license is therefore identified (MIT) and the upstream copyright notice
("Copyright (c) 2026 Nodable") is preserved here alongside the package-level
declaration. This is not an unidentified-license approval.

## MIT License text (applies to every component above licensed MIT)

```
MIT License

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

The per-component copyright lines are the "above copyright notice" required
by the MIT text; they are listed in the attribution table above. js-yaml's
installed LICENSE is a variant MIT text with the same permission grant — its
exact bytes are reproduced in the next section.

## js-yaml 5.6.1 — exact installed LICENSE text

```
(The MIT License)

Copyright (C) 2011-2015 by Vitaly Puzrin

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

Upstream: https://github.com/nodeca/js-yaml

## argparse 3.0.5 — PSF-2.0 (Python Software Foundation License, Version 2)

`argparse` is a transitive dependency of `js-yaml` and is bundled unmodified.
The installed `node_modules/argparse/LICENSE` carries the full PSF-2.0 text;
the package's `package.json` declares the legacy `Python-2.0` SPDX alias
(same license). Obligations (repository `docs/LICENSE-POLICY.md` §3.2):
copyright notice and license text retained below; the PSF notice unaltered;
no use of the Python name or PSF marks to endorse Leviro products.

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
