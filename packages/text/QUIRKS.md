# Inherited behavior quirks — `@leviro/toolkit-text`

The Markdown→WhatsApp pipeline was ported from Toolbay's
`packages/shared/src/markdown-whatsapp.ts` with its behavior pinned by
Toolbay's own 31-case regression suite (now ported to
`packages/text/test/markdown-whatsapp.spec.ts`). These quirks survived the
port on purpose: changing them silently would change every converted
document. Each one lists the proposed fix and why it is not applied yet.

## 1. Angle-bracket autolinks are deleted, not kept

`<https://example.com>` comes out as an empty line, not as the URL.

Cause: step 2 strips HTML tags (`<` + letter … `>`) before step 4's autolink
rule ever sees the text, and `<https:…>` starts with a letter. The old
pipeline's autolink regex was therefore dead code — the Toolkit port removed
it entirely (it cost 115 s on 4 MB of `<https:aaa…` input).

Proposed fix: run autolink extraction before HTML stripping, or exclude
`https?:`/`mailto:` prefixes from the tag rule. Breaking: documents that
relied on the deletion keep their URLs instead — visible output change.

## 2. A heading eats the blank line after it

`# Title\n\nBody` converts to `*Title*\nBody` — the paragraph break after a
heading disappears. The heading rule's trailing `\s*` matches newlines, and
`$` (multiline) sits at the start of the next content line, so the blank line
is consumed as part of the match. Blockquote unwrapping (`^\s*>\s?`) has the
same newline-eating shape.

Proposed fix: replace the trailing `\s*#*\s*$` with `[ \t]*#*[ \t]*$`.
Breaking: every converted document with headings gains a blank line.

## 3. Arabic sentence terminators are not counted

`countTextStats` splits sentences on `[.!?]+` only. The Arabic question mark
`؟` and Urdu full stop `۔` do not split, so Arabic prose routinely reports
fewer sentences than a reader counts. Inherited byte-for-byte from Toolbay's
WordCounter.

Proposed fix: opt-in option `sentenceTerminators: RegExp` (or a built-in
`arabic: true` flag adding `؟۔`), default off for compatibility.

## 4. `characters` counts UTF-16 code units

`countTextStats().characters` is `text.length`: an emoji (astral plane)
counts as 2, a combining mark as 1 per mark. Inherited from Toolbay.

Proposed fix: opt-in `codePoints: true` using the spread iterator. Default
off so existing counts do not shift.

## 5. Checked task lists were broken upstream — fixed here

Toolbay's checked-task regex was `\[xX]\s+`: `xX` as two literal characters
with no closing bracket, so it only ever matched a literal `- [xX]` line and
real `- [x] done` shipped unconverted. The Toolkit port uses `\[[xX]\]\s+`.
This is the one deliberate behavioral divergence from Toolbay, logged in
PROVENANCE.md and pinned by `packages/text/test/markdown-whatsapp.spec.ts`.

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

Mirrors Toolbay's TashkeelRemover toggle (default off). `normalizeArabic`,
by contrast, always strips tatweel — it exists for matching, where the
stretching dash is noise. The two functions are deliberately different.
