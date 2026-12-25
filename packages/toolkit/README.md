# @leviro/toolkit

Every [Leviro Toolkit](https://github.com/leviro/toolkit) package in one install.

```sh
npm install @leviro/toolkit
```

```ts
import { mergePdf } from '@leviro/toolkit/pdf';
import { slugify } from '@leviro/toolkit/text';
import { qrSvg } from '@leviro/toolkit/utils/qr';
```

## Paths

Replace `@leviro/toolkit-` with `@leviro/toolkit/` in any import. Both load the same code.

| Path                        | Package                                                                                |
| --------------------------- | -------------------------------------------------------------------------------------- |
| `@leviro/toolkit/pdf`       | [`@leviro/toolkit-pdf`](https://www.npmjs.com/package/@leviro/toolkit-pdf)             |
| `@leviro/toolkit/image`     | [`@leviro/toolkit-image`](https://www.npmjs.com/package/@leviro/toolkit-image)         |
| `@leviro/toolkit/text`      | [`@leviro/toolkit-text`](https://www.npmjs.com/package/@leviro/toolkit-text)           |
| `@leviro/toolkit/data`      | [`@leviro/toolkit-data`](https://www.npmjs.com/package/@leviro/toolkit-data)           |
| `@leviro/toolkit/documents` | [`@leviro/toolkit-documents`](https://www.npmjs.com/package/@leviro/toolkit-documents) |
| `@leviro/toolkit/audio`     | [`@leviro/toolkit-audio`](https://www.npmjs.com/package/@leviro/toolkit-audio)         |
| `@leviro/toolkit/video`     | [`@leviro/toolkit-video`](https://www.npmjs.com/package/@leviro/toolkit-video)         |
| `@leviro/toolkit/utils`     | [`@leviro/toolkit-utils`](https://www.npmjs.com/package/@leviro/toolkit-utils)         |
| `@leviro/toolkit/core`      | [`@leviro/toolkit-core`](https://www.npmjs.com/package/@leviro/toolkit-core)           |

The root groups them by name:

```ts
import { pdf, text } from '@leviro/toolkit';

await pdf.mergePdf([first, second]);
```

A path loads one package. In CommonJS the root loads all nine, so use the paths there.

Some paths need an engine that you install yourself, such as `sharp` or `pdfjs-dist`. The README of
each package says which.

## License

MIT
