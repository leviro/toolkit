---
'@leviro/toolkit-text': patch
'@leviro/toolkit-data': patch
---

Fix four bugs across text and data utilities:

- `@leviro/toolkit-text`: check `tr.childNodes` in `htmlToMarkdown` GFM `isHeadingRow` so `<th>` heading rows inside `<tbody>` or directly under `<table>` convert to Markdown pipe tables.
- `@leviro/toolkit-text`: treat the Arabic question mark (`؟`) as a sentence terminator in `countTextStats`.
- `@leviro/toolkit-text`: unwrap `<http(s):...>` and `<mailto:...>` autolinks linearly before HTML tag stripping in `markdownToWhatsapp` while keeping inline code spans and fenced code blocks byte-identical.
- `@leviro/toolkit-data`: deduplicate identical object shapes across keys in `jsonToTypeScript`.
