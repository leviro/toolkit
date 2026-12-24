# Third-Party Notices — @leviro/toolkit-documents

Copyright 2026 Abdelrhman Diab. Licensed MIT (see `LICENSE`).

This file ships inside the published `@leviro/toolkit-documents` tarball. It
is the redistribution-notice record for the third-party code this package
depends on, per the repository's `docs/LICENSE-POLICY.md` §3 (the repository
root additionally carries the full record in `THIRD_PARTY_NOTICES.md`).

Unlike `@leviro/toolkit-pdf` and `@leviro/toolkit-data`, this package's `dist`
keeps its third-party dependencies **external** (`pdf-lib`, `@pdf-lib/fontkit`,
and `fflate` are declared in `dependencies` and installed alongside it, not
inlined into the bundle). The notices ship inside the tarball so all
obligations travel with the package across every installation channel.

Licenses were verified against the installed license files and upstream
provenance recorded in `docs/DEPENDENCY-AUDIT.md`.

## Dependency components — exact attribution

| Package                   | Version | License              | Copyright / Verified Attribution                                                             |
| ------------------------- | ------- | -------------------- | -------------------------------------------------------------------------------------------- |
| `pdf-lib`                 | 1.17.1  | MIT                  | Copyright (c) 2019 Andrew Dillon                                                             |
| `@pdf-lib/fontkit`        | 1.1.1   | MIT (see provenance) | Upstream `foliojs/fontkit`: Copyright (c) 2014-present Devon Govett (fork `Hopding/fontkit`) |
| `fflate`                  | 0.8.4   | MIT                  | Copyright (c) 2026 Arjun Barrett                                                             |
| `@pdf-lib/standard-fonts` | 1.0.0   | MIT                  | Copyright (c) 2018 Andrew Dillon                                                             |
| `@pdf-lib/upng`           | 1.0.1   | MIT                  | Copyright (c) 2017 Photopea                                                                  |
| `pako`                    | 1.0.11  | MIT **and** Zlib     | Copyright (C) 2014-2017 by Vitaly Puzrin and Andrei Tuputcyn                                 |
| `tslib`                   | 1.14.1  | 0BSD                 | Copyright (c) Microsoft Corporation                                                          |

(`@pdf-lib/standard-fonts`, `@pdf-lib/upng`, `pako` and `tslib` are transitive
dependencies of `pdf-lib`; `pako` is additionally a dependency of
`@pdf-lib/fontkit`. They are listed because they install into every consumer
of this package.)

No GPL, AGPL, LGPL, SSPL, BUSL/BSL, or non-commercial-licensed code is
depended on by this package.

### `@pdf-lib/fontkit` 1.1.1 — verified provenance and embedded notices

`@pdf-lib/fontkit` is published from `https://github.com/Hopding/fontkit` as
a fork of `https://github.com/foliojs/fontkit` (created for `pdf-lib`).

- **Upstream license (`foliojs/fontkit`):** MIT License, `Copyright (c) 2014-present Devon Govett`
  (verified from upstream `foliojs/fontkit` `LICENSE`).
- **Fork declaration (`Hopding/fontkit`):** `README.md` explicitly identifies
  the repository as a fork of `https://github.com/foliojs/fontkit`, lists fork
  commits (compressed shaper JSON, UMD+ES builds, CSP `new Function` removal)
  and initial npm release commit `873b05d23aecb9f0142fc3ebda593fd2a7d81c17`
  (2018-12-19), and links `[MIT](https://choosealicense.com/licenses/mit/)`.
  `package.json` declares `"license": "MIT"`, author `Andrew Dillon
  <andrew.dillon.j@gmail.com>`, and contributor `Devon Govett`.
- **Provenance scope and integrity pin:** Neither the 25-file npm tarball
  (4,299,890 unpacked bytes) nor the `Hopding/fontkit` fork repository carries
  a standalone root `LICENSE` file (`GitHub license: null`), and the compiled
  `dist` bundles are not byte-compared against a `v1.1.1` git tag. No fork
  copyright line is invented here; the exact npm tarball is pinned by:
  - tarball sha256: `6dd0ae9209fce419b2ed76c97166863167b4df56d75fbe3c7f1d1e6e49c85867`
  - lockfile integrity: `sha512-KjMd7grNapIWS/Dm0gvfHEilSyAmeLvrEGVcqLGi0VYebuqqzTbgF29efCx7tvx+IEbG3zQciRSWl3GkUSvjZg==`
  - npm registry shasum: `f18473892b65e3253eb73f4569785abd2c03b1e0`
- **Embedded third-party notices in `@pdf-lib/fontkit` `dist` bundles:**
  - `@pdf-lib/brotli`: `Copyright 2013 Google Inc. All Rights Reserved.` — Apache License, Version 2.0 (reproduced below).
  - `base64-arraybuffer`: `Copyright (c) 2012 Niklas von Hertzen` — MIT License.
  - Node `string_decoder` polyfill: `Copyright Joyent, Inc. and other Node contributors.` — MIT License.

### pako — full `(MIT AND Zlib)` obligations

pako's `package.json` declares **both** licenses (`"(MIT AND Zlib)"`); its
shipped `LICENSE` file carries the MIT grant. Both declarations are treated
as binding and BOTH license texts are reproduced below, so every obligation
of either license travels with the package: the MIT copyright/permission
notice, and the Zlib notice with its three restrictions (origin not
misrepresented; altered versions marked; notice not removed from source
distributions — satisfied by keeping this file in the tarball and source
distribution unaltered).

pako is a port of the zlib compression library, and the Zlib declaration
carries the copyright of that original work:

```
Copyright (C) 1995-2017 Jean-loup Gailly and Mark Adler
```

Both copyright holders are attributed here per the upstream zlib notice;
pako's own copyright ("Copyright (C) 2014-2017 by Vitaly Puzrin and Andrei
Tuputcyn") is attributed in the table above.

## MIT License text (applies to pdf-lib, foliojs/fontkit / @pdf-lib/fontkit, fflate, @pdf-lib/standard-fonts, @pdf-lib/upng, pako, and embedded Joyent / Niklas von Hertzen notices)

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
by the MIT text; they are listed in the attribution table and provenance
section above. pako's installed LICENSE is the same MIT grant ("(The MIT
License)") with the line "Copyright (C) 2014-2017 by Vitaly Puzrin and Andrei
Tuputcyn" in place of the pdf-lib copyright line. fflate's installed LICENSE
carries "Copyright (c) 2026 Arjun Barrett".

### Zlib License text (applies to pako, in addition to MIT)

Reproduced verbatim (the standard zlib license, SPDX `Zlib`; pako's upstream
references it from its `package.json` declaration):

```
This software is provided 'as-is', without any express or implied
warranty.  In no event will the authors be held liable for any damages
arising from the use of this software.

Permission is granted to anyone to use this software for any purpose,
including commercial applications, and to alter it and redistribute it
freely, subject to the following restrictions:

1. The origin of this software must not be misrepresented; you must not
   claim that you wrote the original software. If you use this software
   in a product, an acknowledgment in the product documentation would be
   appreciated but is not required.
2. Altered source versions must be plainly marked as such, and must not be
   misrepresented as being the original software.
3. This notice may not be removed or altered from any source distribution.
```

### Apache License, Version 2.0 notice (applies to `@pdf-lib/brotli` embedded in `@pdf-lib/fontkit`)

```
Copyright 2013 Google Inc. All Rights Reserved.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```

Upstream:

- pdf-lib: https://github.com/Hopding/pdf-lib
- @pdf-lib/fontkit: https://github.com/Hopding/fontkit (fork of https://github.com/foliojs/fontkit)
- fflate: https://github.com/101arrowz/fflate
- @pdf-lib/standard-fonts: https://github.com/Hopding/standard-fonts
- @pdf-lib/upng: https://github.com/Hopding/upng
- pako: https://github.com/nodeca/pako

## tslib 1.14.1 — 0BSD (ISC-style, zero-clause BSD)

The installed `node_modules/tslib/LICENSE.txt` carries the full text; it is
reproduced verbatim below.

```
Copyright (c) Microsoft Corporation.

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.
```

Upstream: https://github.com/microsoft/tslib
