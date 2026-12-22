# @leviro/toolkit-text

Pure text toolkit: Markdown→WhatsApp conversion, Arabic normalization, tashkeel removal, Arabic-Indic digit normalization, script detection, and text statistics. Zero UI, zero framework, zero external dependencies beyond [`@leviro/toolkit-core`](../core).

```sh
npm install @leviro/toolkit-text
```

- **Runtimes:** Node.js ≥ 20 (ESM + CJS), evergreen browsers, edge workers.
- **Size:** ≤ 15 kB minified+gzipped (CI-enforced; currently ~2 kB).
- **License:** MIT. Extracted from Leviro Toolbay under owner relicensing authorization — see the repo's PROVENANCE.md.

## API

### `markdownToWhatsapp(md, options)`

Convert a Markdown document to WhatsApp-flavoured text. Tables become one labelled block per row; headings become WhatsApp bold; images and HTML are stripped; links collapse to bare URLs; task lists become ☐/☑.

`options.rowLabel` is **optional**; the default (`defaultRowLabel`) is the
locale-neutral `#1`, `#2`, … because the table row heading is rendered into
the user's output and a pure package has no locale. Pass your own for a
language-specific heading:

```ts
import { markdownToWhatsapp } from '@leviro/toolkit-text';

markdownToWhatsapp('| المنتج | السعر |\n|---|---|\n| قمح | ١٠٠ |', {
  rowLabel: (n) => `البند ${n}`,
});
// *البند 1*
// - المنتج: قمح
// - السعر: ١٠٠
```

`options.maxChars` (default 5,000,000) rejects oversized input with `ToolkitError('LIMIT_EXCEEDED')`; `options.maxOutputChars` (default 25,000,000) rejects an oversized converted document, checked as the table step renders. Invalid (non-positive/NaN) limits throw `ToolkitError('INVALID_INPUT')` rather than silently disabling the check.

### Arabic helpers

```ts
import {
  removeTashkeel,
  normalizeArabic,
  normalizeDigits,
  detectScript,
  arabicLetterRatio,
} from '@leviro/toolkit-text';

removeTashkeel('السَّلَامُ عَلَيْكُمْ'); // 'السلام عليكم' (visual strip only)
removeTashkeel('عــربـي', { tatweel: true }); // 'عربي'

normalizeArabic('الإدارة'); // 'الاداره' — folds أإآٱ→ا, ى→ي, ة→ه, strips tashkeel+tatweel (for matching)

normalizeDigits('السنة ٢٠٢١'); // 'السنة 2021' — Arabic-Indic ٠-٩ and Extended ۰-۹

detectScript('مرحبا React 2026'); // 'ar' | 'en' | 'mixed' | 'unknown'
arabicLetterRatio('نص عربي'); // 1 (or null when no letters)
```

`detectScript` counts **letters only** — digits and punctuation are script-neutral, so a table of numbers is not a language. Thresholds: ≥ 0.7 Arabic → `ar`, ≤ 0.15 → `en`, otherwise `mixed` (a real answer for Gulf-market text mixing Arabic prose with Latin tech names).

### `countTextStats(text, options?)`

```ts
import { countTextStats } from '@leviro/toolkit-text';

countTextStats('مرحبا بالعالم\n\nكيف حالك؟');
// { words: 4, characters: 24, sentences: 1, paragraphs: 2, readingTimeSec: 2 }
```

Words are whitespace-separated (works identically in any script); sentences split on `.!?` runs; paragraphs on blank lines. `readingTimeSec` is an estimate at `options.readingWpm` (default 200). All functions accept `maxChars` (default 5 MB) and throw `ToolkitError('LIMIT_EXCEEDED')`.

### `decodeUnicodeEscapes(text, options?)`

```ts
import { decodeUnicodeEscapes } from '@leviro/toolkit-text';

decodeUnicodeEscapes('"name": "\\u0627\\u0633\\u0627\\u0645\\u0629"');
// => '"name": "اسامة"'
```

Replaces `\uXXXX` escape sequences — how JSON and API payloads ship text they
cannot carry as raw non-ASCII — with the characters they denote. Arabic is the
primary use case; the function is script-agnostic. Only the four-hex-digit
form is decoded (`\u{627}`, `\x41`, and malformed escapes are left as
written); adjacent surrogate escapes combine into astral characters
(`\ud83d\ude00` → 😀). Companions: `countUnicodeEscapes`, `hasUnicodeEscapes`.

## Errors

All functions throw `ToolkitError` from `@leviro/toolkit-core`:
`LIMIT_EXCEEDED` for the input/output budgets, `INVALID_INPUT` for invalid
options (non-function `rowLabel`, non-positive or NaN limits). The functions
are pure and total over all string inputs: no other failure mode exists.

Inherited behavior quirks (angle-bracket autolinks deleted, heading blank-line
eater, Arabic sentence terminators, UTF-16 character counts) are documented
with proposed fixes in [QUIRKS.md](./QUIRKS.md).

## Development

See the repository README. Package scripts: `build` (tsup dual ESM/CJS), `test` (Vitest, incl. the regression suite ported from Toolbay's `markdown-whatsapp.test.mjs`), `size`, `lint:pack`.
