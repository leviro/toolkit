# Third-Party Notices — @leviro/toolkit-pdf

Copyright 2026 Abdelrhman Diab. Licensed MIT (see `LICENSE`).

This file ships inside the published `@leviro/toolkit-pdf` tarball. It is
the redistribution-notice record for the third-party code that `tsup`
inlines into this package's `dist` bundle, per the repository's
`docs/LICENSE-POLICY.md` §3 (the repository root additionally carries the
full record in `THIRD_PARTY_NOTICES.md`).

Licenses were verified against the license files of the exact installed
versions on 2026-12-23; evidence: `docs/DEPENDENCY-AUDIT.md`.

## Bundled components — exact attribution

| Package                   | Version | License | Copyright (per the installed license file)                   |
| ------------------------- | ------- | ------- | ------------------------------------------------------------ |
| `pdf-lib`                 | 1.17.1  | MIT     | Copyright (c) 2019 Andrew Dillon                             |
| `@pdf-lib/standard-fonts` | 1.0.0   | MIT     | Copyright (c) 2018 Andrew Dillon                             |
| `@pdf-lib/upng`           | 1.0.1   | MIT     | Copyright (c) 2017 Photopea                                  |
| `pako`                    | 1.0.11  | MIT     | Copyright (C) 2014-2017 by Vitaly Puzrin and Andrei Tuputcyn |

pako's `package.json` additionally declares "Zlib" (`(MIT AND Zlib)`), but
its shipped LICENSE file is MIT-only (verified from the installed package
2026-12-23); the Zlib license is permissive MIT-class, and unmodified
bundling with the notice above satisfies both declarations.
| `tslib` | 1.14.1 | 0BSD | Copyright (c) Microsoft Corporation |

All components are bundled unmodified. No GPL, AGPL, LGPL, SSPL, BUSL/BSL,
or non-commercial-licensed code is bundled by this package.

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
