# @leviro/toolkit-text

Pure text toolkit: Markdown→WhatsApp conversion, Arabic normalization, Franco-Arab transliteration, tashkeel removal, script detection, text statistics, case conversion, line tools, line diff, slugify, literal find/replace, SQL/CSS minify+beautify, Morse, SEO meta tags and fancy text — plus `Markdown→HTML` and `HTML→Markdown` subpaths on optional `marked`/`turndown` peers. Zero UI, zero framework. The root entry has **no third-party dependencies**; `@leviro/toolkit-core` is the only dependency and the two peer engines are opt-in subpaths.

```sh
npm install @leviro/toolkit-text
# optional engines (only for the /markdown and /html-to-markdown subpaths):
npm install marked        # Markdown → HTML
npm install turndown      # HTML → Markdown
```

- **Runtimes:** Node.js ≥ 20 (ESM + CJS), evergreen browsers, edge workers.
- **Size:** ≤ 15 kB minified+gzipped for the root entry (CI-enforced; currently ~9 kB).
- **License:** MIT.

## Subpath map

| Subpath                                 | Contents                                            | Peers                 |
| --------------------------------------- | --------------------------------------------------- | --------------------- |
| `@leviro/toolkit-text`                  | everything below except the two peer-engine entries | none                  |
| `@leviro/toolkit-text/manifest`         | `textDescriptors: ToolDescriptor[]` catalog         | none                  |
| `@leviro/toolkit-text/markdown`         | `markdownToHtml`, `escapeHtml`                      | `marked` (optional)   |
| `@leviro/toolkit-text/html-to-markdown` | `htmlToMarkdown`                                    | `turndown` (optional) |

## Limits (all functions)

Every function validates string inputs and options (`ToolkitError('INVALID_INPUT')`)
and accepts `options.limits` merged over `DEFAULT_TEXT_LIMITS`
(`maxInputChars: 5_000_000`, `maxOutputChars: 25_000_000`, `maxLines: 200_000`,
`maxLinesPerSide: 2_000`; the `0.1.0` helpers also accept `options.maxChars`).
Limits must be positive safe integers — anything else throws
`ToolkitError('INVALID_INPUT')`; oversized inputs and outputs throw
`ToolkitError('LIMIT_EXCEEDED')`. Limits are never silently disabled. Pure
transforms enforce `maxOutputChars` incrementally during amplification where
possible; the optional peer adapters (`markdownToHtml`, `htmlToMarkdown`)
check `maxOutputChars` before returning the string produced atomically by
`marked`/`turndown`.

## 0.2.0 API (root entry)

### `convertCase(text, mode, options?)`

One of eight cases: `upper | lower | title | sentence | camel | pascal | snake | kebab`.
`mode` is validated against a fixed table — no caller-supplied pattern ever
reaches a regex.

```ts
convertCase('hello world', 'title'); // 'Hello World'
convertCase('hello world foo_bar', 'camel'); // 'helloWorldFooBar'
```

Known quirk (documented, not fixed): the identifier cases tokenise on
`[A-Za-z0-9]+`, so Arabic/Chinese input converts to the Latin words inside
it (or `''`).

### `transformLines(text, options?)`

trim → case → strip-empty → dedupe → sort → number, with the defaults
(dedupe/trim/removeEmpty on, sort/case off) and comparators (`localeCompare`
asc/desc, `length` for `len`, reverse).

```ts
transformLines('  b  \na\nb\n\n', { sort: 'asc', numberLines: true });
// '1. a\n2. b'
```

### `francoToArabic(text)` / `arabicToFranco(text)`

Heuristic Franco-Arab (Arabizi) transliteration: digram table, numerals
(3=ع, 5=خ, 7=ح…), and tashkeel strip on the Arabic→Franco direction.

```ts
francoToArabic('3ayza'); // 'عايزا'-class output
arabicToFranco('شمس'); // 'shms'
```

### `diffLines(left, right, options?)`

O(N×M) LCS table (flat `Int32Array`).
Rows are `{ type: 'same' | 'add' | 'remove', text }`. **Memory knob:**
`limits.maxLinesPerSide` (default 2 000 ≈ 16 MB of table); raising it costs
quadratically by you, never silently.

### `slugify(text, options?)`

NFKD, strip combining marks, optional lowercase, keep `[a-zA-Z0-9]` (and
optionally the Arabic block), one separator per disallowed run.
**No regex is ever built from your separator** (the component interpolated it
into a `RegExp`).

```ts
slugify('Hello World!'); // 'hello-world'
slugify('مرحبا', { transliterate: true }); // 'mrhba' (heuristic, letters-only)
slugify('مرحبا React', { keepArabic: true }); // 'مرحبا-react'
```

### `findReplace(text, options)` — literal only

`{ find, replace = '', caseSensitive = false, all = true }` →
`{ text, count }`. **There is no regex mode, by design** (user regexes are
a ReDoS vector): `text`, `find`, and `replace` are all literal strings bounded
by `maxInputChars`, `maxOutputChars` is enforced incrementally as segments are
assembled, and `$&`/`$1` are never expanded. `count` always reports every
occurrence, even when `all: false` replaces only the first.

### `minifySql` / `formatSql(sql, options?)`

Tokenizer-based: string literals and comments
survive `formatSql` untouched; `minifySql` (Toolkit-new) drops comments and
collapses whitespace without rewriting any SQL. Dialect-agnostic.

### `minifyCss` / `beautifyCss(css, options?)`

Regex-chain minifier and brace-walking beautifier. **Not string-aware** — a `;}` inside a `content:"…"` string
is eaten (documented quirk; fixing it means a real CSS parser).

### `morseEncode` / `morseDecode(text, options?)`

Standard map and separators (`/` words), forgiving in both directions:
unmappable characters are dropped silently. Arabic has no Morse representation.

### `buildSeoMetaTags(data, options?)`

Primary + Open Graph + Twitter `<head>` snippet.
**Security:** every interpolated field is HTML-escaped — raw values would
let a hostile page title become live script.

### `fancyText(text, style, options?)`

Eleven Unicode styled variants (`bold`, `italic`, `bold-italic`, `script`,
`double-struck`, `sans-bold`, `monospace`, `fullwidth`, `circled`,
`strikethrough`, `underline`). ASCII letters/digits only; everything else
passes through.

### Arabic additions

```ts
import { normalizeForMatching, tokenize } from '@leviro/toolkit-text';

normalizeForMatching('الإدارة ١٢٣'); // 'الاداره 123' — normalize+lowercase in one pass
tokenize('Hello, Node.js! C++ #OpenSource v1.2.');
// ['hello', 'node.js', 'c++', '#opensource', 'v1.2'] — script-agnostic
```

## Subpath: `/markdown` (peer: `marked`)

```ts
import { markdownToHtml } from '@leviro/toolkit-text/markdown';

await markdownToHtml('# Hi [x](https://e.com)');
// '<h1>Hi</h1>\n<p><a href="https://e.com" target="_blank" rel="noopener noreferrer nofollow">x</a></p>\n'
```

SAFE BY DEFAULT: raw HTML is escaped (`<script>` becomes inert text) and link
targets are scheme-checked (http(s)/mailto/root-relative only — `javascript:`
and `data:` demote to text). `{ allowRawHtml: true }` is **only** accepted
together with a caller-provided `sanitize(html)` hook; without it,
`ToolkitError('INVALID_INPUT')` — the toolkit will not pick your security
model. `marked` loads lazily: without the peer you get a typed
`ToolkitError('ENGINE_MISSING')`, not a bundle crash.

## Subpath: `/html-to-markdown` (peer: `turndown`)

```ts
import { htmlToMarkdown } from '@leviro/toolkit-text/html-to-markdown';

await htmlToMarkdown('<h1>Hi</h1><ul><li>a</li></ul>'); // '# Hi\n\n-   a'
```

GFM tables become pipe tables **only when they have a heading row** (a
table without one stays raw HTML). Strikethrough, task lists
and highlighted code blocks included. On Node the parser is turndown's own
bundled domino; in a stripped environment pass `options.domParser` (any
DOMParser-compatible object) and the parsing is fully yours. Without the
`turndown` peer: typed `ToolkitError('ENGINE_MISSING')`.

## `/manifest`

```ts
import { textDescriptors } from '@leviro/toolkit-text/manifest';
// ToolDescriptor[] — ids, runtimes, default limits, peer notes. Static data.
```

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

Additive options keep the default output unchanged and unlock idempotent
chat/display-boundary formatting (`mode: 'chat'`):

- **`mode?: 'default' | 'chat'`** — `'chat'` shields bare URLs (`https://`, `www.`),
  backslash escapes, `~~~`/unclosed code fences, and double-backtick spans
  (` `x` ` → ` ```x``` `); preserves native WhatsApp `*bold*`/`_italic_`/`~strike~`,
  `> ` blockquotes, and blank lines; converts `***`/`___`, word-bounded `__`,
  Setext headings, `label: url` links/images (with balanced parentheses and
  `<url> "title"`), `• ` bullets, `1)` → `1. `, horizontal rules, and card tables.
- **`tableStyle?: 'blocks' | 'cards'`** — defaults to `'blocks'` in `'default'`
  mode and `'cards'` in `'chat'` mode (`📋 *<col0>*` + `  • *<Header>:* <val>`,
  single-column lists, header-only summaries, `<br>` continuation indentation,
  and adjacent table separation).
- **`columnLabel?: (index: number) => string`** — fallback label for extra
  table cells beyond the header count in `'cards'` tables (default `#N`).
- **`horizontalRule?: string`** (default `'──────────'`), **`cardPrefix?: string`**
  (default `'📋 '`), **`emptyCell?: string`** (default `'—'`).

`options.limits` (merged with legacy `options.maxChars` / `options.maxOutputChars` via `Math.min`, defaults 5,000,000 / 25,000,000) rejects oversized input with `ToolkitError('LIMIT_EXCEEDED')` and oversized converted output, checked as the table step renders and before code-placeholder expansion. Invalid (non-positive/non-integer/NaN) limits throw `ToolkitError('INVALID_INPUT')` rather than silently disabling the check.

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

Words are whitespace-separated (works identically in any script); sentences split on `.!?؟` runs; paragraphs on blank lines. `readingTimeSec` is an estimate at `options.readingWpm` (default 200; must be a positive finite number). All functions accept `limits`/`maxChars` (default 5 MB) and throw `ToolkitError('LIMIT_EXCEEDED')`.

### `decodeUnicodeEscapes(text, options?)`

```ts
import { decodeUnicodeEscapes } from '@leviro/toolkit-text';

decodeUnicodeEscapes('"name": "\\u0627\\u0633\\u0627\\u0645\\u0629"');
// => '"name": "اسامة"'

decodeUnicodeEscapes('a\\nb\\x21\\/', { jsEscapes: true });
// => 'a\nb!/'
```

Replaces `\uXXXX` escape sequences — how JSON and API payloads ship text they
cannot carry as raw non-ASCII — with the characters they denote. Arabic is the
primary use case; the function is script-agnostic. By default only the
four-hex-digit form is decoded (`\u{627}`, `\x41`, and malformed escapes are
left as written); adjacent surrogate escapes combine into astral characters
(`\ud83d\ude00` → 😀). Pass `{ jsEscapes: true }` to also decode JS/JSON
escapes (`\xXX`, `\n`, `\t`, `\r` removed, `\/`, `\"`, `\'`, `\\`).
Companions: `countUnicodeEscapes`, `hasUnicodeEscapes`.

### Web / HTML text decoding

```ts
import {
  decodeHtmlEntities,
  repairMojibake,
  decodeText,
  detectCharset,
  decodeBuffer,
  stripHtml,
} from '@leviro/toolkit-text';

decodeHtmlEntities('&#1575;&#1604; &quot;hi&quot; &amp; &#x627;'); // 'ال "hi" & ا'
repairMojibake('...'); // recovers UTF-8 bytes mis-decoded as Latin-1 (Arabic-aware score)
decodeText('  \\u0645\\u0631\\u062d\\u0628\\u0627&nbsp;a\\/b  '); // 'مرحبا a/b'
detectCharset('text/html; charset=windows-1256'); // 'windows-1256'
decodeBuffer(bytes, 'text/html'); // sniffs header / first-2 KB <meta charset>, falls back to UTF-8
stripHtml('<p>Hi</p><script>x()</script><p>there</p>'); // 'Hi\n there'
```

- **`decodeHtmlEntities(text, options?)`**: decodes hex (`&#x...;`), decimal
  (`&#...;`), and 25 common named HTML entities (`&amp;`, `&nbsp;`, `&mdash;`,
  `&laquo;`, …). Out-of-range numeric code points and unknown names stay literal.
- **`repairMojibake(text, options?)`**: detects UTF-8-as-Latin-1 mojibake pairs,
  re-decodes via `TextDecoder` (browser + Node safe), rejects replacement
  characters, and keeps the repair only when it improves the Arabic/ASCII score.
- **`decodeText(text, options?)`**: runs `decodeUnicodeEscapes(..., { jsEscapes: true })`
  → `decodeHtmlEntities` → `repairMojibake` → collapses whitespace, NBSP,
  zero-width, and bidi marks → trims.
- **`detectCharset(contentType?, headSample?, options?)`**: extracts charset
  from HTTP `Content-Type` or HTML `<meta>` tags in linear time; defaults to `'utf-8'`.
- **`decodeBuffer(input, contentType?, options?)`**: decodes `Uint8Array` /
  `ArrayBuffer` / `ArrayBufferView` using `detectCharset` on the header and
  first 2 KB; falls back to UTF-8 on unknown charsets. Enforces `maxBytes`
  (default `limits.maxInputChars`, 5 MB) before decoding.
- **`stripHtml(html, options?)`**: single-pass linear HTML-to-plain-text
  extractor. Drops `<script>`, `<style>`, `<noscript>`, and comments (unclosed
  hidden blocks hide the rest of the document); maps closing block tags and
  `<br>` to `\n`; decodes HTML entities and normalizes whitespace/newlines.

## Errors

All functions throw `ToolkitError` from `@leviro/toolkit-core`:
`LIMIT_EXCEEDED` for the input/output budgets, `INVALID_INPUT` for invalid
options (non-function `rowLabel`, non-positive or NaN limits). The functions
are pure and total over all string inputs: no other failure mode exists.

Inherited behavior quirks (heading blank-line eater, Urdu full stop, UTF-16
character counts) are documented with proposed fixes in [QUIRKS.md](./QUIRKS.md).

## Development

See the repository README. Package scripts: `build` (tsup dual ESM/CJS), `test` (Vitest, incl. the 31-case markdown→WhatsApp regression suite), `size`, `lint:pack`.
