<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/logo-dark.svg">
  <img src=".github/assets/logo-light.svg" alt="Leviro Toolkit" width="380">
</picture>

**Small, typed TypeScript tools for PDF, images, text, data, audio and video.**<br>
They run in the browser and in Node.js, on your machine, with no account and no API key.

[![npm](https://img.shields.io/npm/v/@leviro/toolkit?label=npm&color=1755ED)](https://www.npmjs.com/package/@leviro/toolkit)
[![CI](https://github.com/leviro/toolkit/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/leviro/toolkit/actions/workflows/ci.yml)
[![Node](https://img.shields.io/badge/node-%E2%89%A5%2020-0CABC9)](#where-it-runs)
[![License: MIT](https://img.shields.io/badge/license-MIT-1755ED)](./LICENSE)

[Packages](#packages) · [Examples](#examples) · [Safety](#safe-with-files-from-strangers) · [Contributing](./CONTRIBUTING.md)

</div>

## Quick start

```sh
npm install @leviro/toolkit
```

```ts
import { mergePdf } from '@leviro/toolkit/pdf';

const merged = await mergePdf([invoicePdf, receiptPdf]); // Uint8Array in, Uint8Array out
```

Need one part only? Install that package, for example `npm install @leviro/toolkit-pdf`, and import
from `@leviro/toolkit-pdf`. Both load the same code, in ESM and CommonJS.

## Packages

| Package                                     | What it does                                                                                                                       |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| [`toolkit-pdf`](./packages/pdf)             | Merge, split, reorder, rotate and inspect PDFs. Turn images into a PDF. Render pages and extract text with `pdfjs-dist`.           |
| [`toolkit-image`](./packages/image)         | Read EXIF, strip JPEG metadata without quality loss, plan crops and resizes, social media sizes. Transform with Canvas or `sharp`. |
| [`toolkit-text`](./packages/text)           | Markdown to WhatsApp, Arabic normalization, Franco-Arabic, slugs, diff, case and line tools.                                       |
| [`toolkit-data`](./packages/data)           | Format JSON and convert between JSON, YAML, CSV and XML. Generate TypeScript types from JSON.                                      |
| [`toolkit-documents`](./packages/documents) | Read and write XLSX files. Create text PDFs, including Arabic with your own font.                                                  |
| [`toolkit-audio`](./packages/audio)         | FFmpeg plans to trim, extract and convert audio, and to make voice notes.                                                          |
| [`toolkit-video`](./packages/video)         | FFmpeg plans to mute, trim and convert video, with runners for Node.js and the browser.                                            |
| [`toolkit-utils`](./packages/utils)         | Passwords, hashes, QR and barcodes, Hijri dates, time zones, cron, calculators, colors and prayer times.                           |
| [`toolkit-core`](./packages/core)           | The shared base: typed errors, file type detection, archive checks and safe file names.                                            |

Every name starts with `@leviro/`. Each package has its own README with the full API.
[`@leviro/toolkit`](./packages/toolkit) installs all nine, with a path for each one.

## Examples

**Take pages out of a PDF**

```ts
import { inspectPdf, splitPdf } from '@leviro/toolkit-pdf';

const { pageCount } = await inspectPdf(pdf);
const firstPages = await splitPdf(pdf, { ranges: '1-3,7' });
```

**Work with Arabic text**

```ts
import { francoToArabic, markdownToWhatsapp, normalizeForMatching } from '@leviro/toolkit-text';

normalizeForMatching('الإدارة ١٢٣'); // 'الاداره 123'
markdownToWhatsapp('**مهم:** الاجتماع الساعة ٥'); // '*مهم:* الاجتماع الساعة ٥'
```

**Convert data**

```ts
import { convertData, jsonToTypeScript } from '@leviro/toolkit-data';

convertData('id,name\n1,Mona\n', 'csv', 'json');
jsonToTypeScript('{"users":[{"id":1,"name":"Mona"}]}');
```

**Remove location data from a photo**

```ts
import { parseExif, stripJpegMetadata } from '@leviro/toolkit-image';

const { gps } = await parseExif(photo);
const { bytes } = await stripJpegMetadata(photo); // the picture itself is not re-encoded
```

**Make a voice note**

```ts
import { toVoiceNote } from '@leviro/toolkit-audio';
import { createNodeFfmpegRunner } from '@leviro/toolkit-video/node-ffmpeg';

const ffmpeg = createNodeFfmpegRunner({ ffmpegPath: 'ffmpeg' });
const ogg = await ffmpeg.run({ plan: toVoiceNote(), input: mp3, inputExt: 'mp3' });
```

## Safe with files from strangers

A bot or a web app opens files that it did not create. The toolkit expects that.

- File size, page, pixel and row limits are on by default. Input size is checked before the file is parsed.
- Archive checks refuse ZIP bombs, path traversal and files that only pretend to be Office documents.
- Spreadsheet output neutralizes formulas, so a cell cannot run one when someone opens the file.
- Long operations accept an `AbortSignal` and a time limit.
- Errors are `ToolkitError` with a stable `code`, so your app can show its own message.

```ts
import { isToolkitError } from '@leviro/toolkit-core';

try {
  await mergePdf(files);
} catch (error) {
  if (isToolkitError(error) && error.code === 'LIMIT_EXCEEDED') showFileTooLarge();
}
```

The limits reduce risk. They do not replace a sandbox. Found a way around one? [Report it privately](./SECURITY.md).

## Where it runs

|                            | Node.js 20+                 | Browser                    |
| -------------------------- | --------------------------- | -------------------------- |
| PDF, text, data, documents | yes                         | yes                        |
| Images                     | with `sharp` for pixel work | with Canvas for pixel work |
| Audio and video            | with your FFmpeg binary     | with `@ffmpeg/ffmpeg`      |

Large engines are never installed for you. `sharp`, `pdfjs-dist`, `qrcode`, `adhan`, `marked`, `turndown` and FFmpeg are added only when you use a feature that needs one. The toolkit makes no network calls and collects no usage data.

## Development

```sh
pnpm install
pnpm verify
```

`pnpm verify` runs every local check, including installs of the packed packages and a real Chromium run. [CONTRIBUTING.md](./CONTRIBUTING.md) explains the rules for tests and dependencies.

More detail: [verified status](./docs/FINAL-STATUS.md) · [dependency policy](./docs/DEPENDENCY-POLICY.md) · [license policy](./docs/LICENSE-POLICY.md) · [use inside a bundled app](./docs/LEVIX-INTEGRATION.md)

## License

[MIT](./LICENSE). Third-party notices are in [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).
