# Inherited behavior quirks — `@leviro/toolkit-text`

The Markdown→WhatsApp pipeline's behavior is pinned by a 31-case
regression suite (`packages/text/test/markdown-whatsapp.spec.ts`). The
quirks below are preserved on purpose: changing them silently would change
every converted document. Each one lists the proposed fix and why it is not
applied yet.

## 1. Angle-bracket autolinks — fixed

`<https://example.com>` and `<mailto:a@b.co>` previously came out empty because
step 2's HTML tag strip ran before autolinks were handled. Autolinks are now
unwrapped linearly in step 1b (after code-span/fence extraction, before HTML
stripping).

## 2. A heading eats the blank line after it

`# Title\n\nBody` converts to `*Title*\nBody` — the paragraph break after a
heading disappears. The heading rule's trailing `\s*` matches newlines, and
`$` (multiline) sits at the start of the next content line, so the blank line
is consumed as part of the match. Blockquote unwrapping (`^\s*>\s?`) has the
same newline-eating shape.

Proposed fix: replace the trailing `\s*#*\s*$` with `[ \t]*#*[ \t]*$`.
Breaking: every converted document with headings gains a blank line.

## 3. Urdu full stop is not a sentence terminator

`countTextStats` splits sentences on `[.!?؟]+` (Latin `.!?` and Arabic question
mark `؟`). The Urdu full stop `۔` does not split.

Proposed fix: opt-in option `sentenceTerminators: RegExp`, default off for
compatibility.

## 4. `characters` counts UTF-16 code units

`countTextStats().characters` is `text.length`: an emoji (astral plane)
counts as 2, a combining mark as 1 per mark.

Proposed fix: opt-in `codePoints: true` using the spread iterator. Default
off so existing counts do not shift.

## 5. Checked task lists — the broken upstream regex is fixed here

The original checked-task regex was `\[xX]\s+`: `xX` as two literal
characters with no closing bracket, so it only ever matched a literal
`- [xX]` line and real `- [x] done` shipped unconverted. This package uses
`\[[xX]\]\s+` — a deliberate behavioral divergence, pinned by
`packages/text/test/markdown-whatsapp.spec.ts`.

## 6. `\\uXXXX` has no escape-level concept

`decodeUnicodeEscapes('\\\\u0041')` decodes to `\A` — the regex finds a
backslash followed by `u` + four hex digits wherever it occurs, so a doubled
backslash decodes at its second slash. JSON's own `\\u0041` (a literal
backslash then "u0041") is therefore not preserved. Inherited from the
converter's original one-regex design.

Proposed fix: a scan that treats `\\` as an escaped backslash and skips it.
Breaking: outputs with doubled backslashes change.

## 7. Table row headings default to `#1`, not a word

The default `rowLabel` is locale-neutral (`#1`, `#2`, …) because the heading
is rendered into the user's output and a pure package has no locale. Pass
`rowLabel: (n) => \`البند ${n}\`` for a language-specific heading.

## 8. `removeTashkeel` keeps tatweel by default

Default off, as a separate opt-in. `normalizeArabic`,
by contrast, always strips tatweel — it exists for matching, where the
stretching dash is noise. The two functions are deliberately different.
