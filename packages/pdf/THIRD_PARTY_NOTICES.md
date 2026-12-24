# Third-Party Notices — @leviro/toolkit-pdf

Copyright 2026 Abdelrhman Diab. Licensed MIT (see `LICENSE`).

This file ships inside the published `@leviro/toolkit-pdf` tarball. It is
the redistribution-notice record for the third-party code that `tsup`
inlines into this package's `dist` bundle (`pdf-lib` and its closure are
declared in `devDependencies` and bundled at build time, so consumers do not
install them separately at runtime), per `docs/LICENSE-POLICY.md` §3 (the
repository root additionally carries the full record in
`THIRD_PARTY_NOTICES.md`).

Licenses were verified against the license files of the exact installed
versions on 2026-12-23; evidence: `docs/DEPENDENCY-AUDIT.md`.

## Optional peer dependencies — NOT bundled

- `pdfjs-dist` (Apache-2.0) is an **optional peer dependency** used only by the
  `./browser-render` and `./text-extract` subpaths. It is never inlined into
  this package's `dist` bundle or shipped in its tarball; a consumer that
  opts in installs it separately and its license files travel with that
  installation.
- `sharp` (Apache-2.0) is an **optional peer dependency** of the workspace
  package `@leviro/toolkit-image`, reached lazily only through that package's
  `./node-sharp` subpath when a caller requests resizing/format conversion.
  Neither `sharp` nor its platform-specific libvips binaries (LGPL-3.0) are
  dependencies, bundled code, or installed by this package.

## Bundled components — exact attribution

| Package                   | Version | License          | Copyright (per the installed license file)                   |
| ------------------------- | ------- | ---------------- | ------------------------------------------------------------ |
| `pdf-lib`                 | 1.17.1  | MIT              | Copyright (c) 2019 Andrew Dillon                             |
| `@pdf-lib/standard-fonts` | 1.0.0   | MIT              | Copyright (c) 2018 Andrew Dillon                             |
| `@pdf-lib/upng`           | 1.0.1   | MIT              | Copyright (c) 2017 Photopea                                  |
| `pako`                    | 1.0.11  | MIT **and** Zlib | Copyright (C) 2014-2017 by Vitaly Puzrin and Andrei Tuputcyn |
| `tslib`                   | 1.14.1  | 0BSD             | Copyright (c) Microsoft Corporation                          |

All components are bundled unmodified. No GPL, AGPL, LGPL, SSPL, BUSL/BSL,
or non-commercial-licensed code is bundled by this package.

### pako — full `(MIT AND Zlib)` obligations

pako's `package.json` declares **both** licenses (`"(MIT AND Zlib)"`); its
shipped `LICENSE` file carries the MIT grant. Both declarations are treated
as binding and BOTH license texts are reproduced below, so every obligation
of either license travels with the bundle: the MIT copyright/permission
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

## MIT License text (applies to pdf-lib, @pdf-lib/standard-fonts, @pdf-lib/upng)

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
by the MIT text; they are listed in the attribution table above. pako's
installed LICENSE is the same MIT grant with the line "Copyright (C) 2014-2017
by Vitaly Puzrin and Andrei Tuputcyn" in place of the pdf-lib copyright line.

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

Upstream:

- pdf-lib: https://github.com/Hopding/pdf-lib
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
