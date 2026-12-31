import { describe, expect, it } from 'vitest';
import { markdownToWhatsapp } from '../src/markdown-whatsapp.js';

/**
 * Regression suite: 31 executable cases pinning the pipeline's output.
 * Expected outputs are pinned literals, so any behavioral
 * drift shows up here as a diff.
 */

const label = (n: number) => `Item ${n}`;
const convert = (md: string) => markdownToWhatsapp(md, { rowLabel: label });

const TABLE = [
  '| Name | Price | Stock |',
  '|------|------:|------:|',
  '| iPhone | 1000 | 5 |',
  '| Samsung | 800 | 3 |',
].join('\n');

describe('markdownToWhatsapp — the shape the feature exists to produce', () => {
  it('a table becomes one labelled block per data row', () => {
    expect(convert(TABLE)).toBe(
      [
        '*Item 1*',
        '- Name: iPhone',
        '- Price: 1000',
        '- Stock: 5',
        '',
        '*Item 2*',
        '- Name: Samsung',
        '- Price: 800',
        '- Stock: 3',
      ].join('\n'),
    );
  });

  it('the header row labels the values and is never itself a block', () => {
    const out = convert(TABLE);
    expect(out.match(/- Name:/g)).toHaveLength(2);
    expect(out).not.toContain('- Name: Name');
    expect(out).not.toContain('|');
  });

  it('the block heading is WhatsApp bold, not italic', () => {
    const out = convert(TABLE);
    expect(out).toContain('*Item 1*');
    expect(out).not.toContain('_Item 1_');
  });

  it('numbering restarts for each table in a document', () => {
    const two = `${TABLE}\n\nSome prose.\n\n| City |\n|------|\n| Cairo |`;
    const out = convert(two);
    expect(out).toContain('*Item 1*\n- Name: iPhone');
    expect(out).toContain('*Item 1*\n- City: Cairo');
    expect(out.match(/\*Item 1\*/g)).toHaveLength(2);
  });

  it('the row label is the caller’s, so the block heading can be localised', () => {
    const out = markdownToWhatsapp(TABLE, { rowLabel: (n) => `عنصر ${n}` });
    expect(out).toContain('*عنصر 1*');
    expect(out).toContain('*عنصر 2*');
    expect(out).not.toContain('Item');
  });
});

describe('markdownToWhatsapp — what is and is not a table', () => {
  it('every alignment syntax is recognised as a delimiter row, never as data', () => {
    for (const delimiter of [
      '|---|---|',
      '| --- | --- |',
      '|:---|---:|',
      '|:---:|:---:|',
      '| :--- | ---: |',
      '|-|-|',
    ]) {
      const out = convert(`| A | B |\n${delimiter}\n| 1 | 2 |`);
      expect(out).toBe('*Item 1*\n- A: 1\n- B: 2');
    }
  });

  it('a table without the outer pipes is still a table', () => {
    expect(convert('A | B\n--- | ---\n1 | 2')).toBe('*Item 1*\n- A: 1\n- B: 2');
  });

  it('a single-column table works', () => {
    expect(convert('| City |\n|------|\n| Cairo |\n| Dubai |')).toBe(
      '*Item 1*\n- City: Cairo\n\n*Item 2*\n- City: Dubai',
    );
  });

  it('a horizontal rule is not a delimiter row', () => {
    expect(convert('Before\n\n---\n\nAfter')).toBe('Before\n\nAfter');
  });

  it('a setext heading underline is not a delimiter row', () => {
    const out = convert('Title\n---\nBody');
    expect(out).toContain('Title');
    expect(out).toContain('Body');
    expect(out).not.toContain('Item 1');
  });

  it('prose containing a pipe is left alone', () => {
    const md = 'Run `a | b` in the shell.\nIt pipes a into b.';
    expect(convert(md)).toBe('Run `a | b` in the shell.\nIt pipes a into b.');
  });

  it('a header and delimiter with no data rows leaves nothing behind', () => {
    expect(convert('Before\n\n| A | B |\n|---|---|\n\nAfter')).toBe('Before\n\nAfter');
  });
});

describe('markdownToWhatsapp — cell edge cases', () => {
  it('an empty cell contributes no line rather than a dangling label', () => {
    const out = convert('| Name | Price | Stock |\n|---|---|---|\n| iPhone |  | 5 |');
    expect(out).toBe('*Item 1*\n- Name: iPhone\n- Stock: 5');
    expect(out).not.toContain('- Price:');
  });

  it('a row whose cells are all empty takes no block and no number', () => {
    const out = convert('| A | B |\n|---|---|\n| 1 | 2 |\n|  |  |\n| 3 | 4 |');
    expect(out).toBe('*Item 1*\n- A: 1\n- B: 2\n\n*Item 2*\n- A: 3\n- B: 4');
  });

  it('a value with no header is emitted without a label', () => {
    expect(convert('| A |\n|---|\n| 1 | 2 |')).toBe('*Item 1*\n- A: 1\n- 2');
  });

  it('a row shorter than the header only reports the cells it has', () => {
    expect(convert('| A | B | C |\n|---|---|---|\n| 1 | 2 |')).toBe('*Item 1*\n- A: 1\n- B: 2');
  });

  it('an empty header cell leaves its value unlabelled', () => {
    expect(convert('| A |  |\n|---|---|\n| 1 | 2 |')).toBe('*Item 1*\n- A: 1\n- 2');
  });

  it('an escaped pipe stays inside its cell', () => {
    const out = convert('| Cmd | Note |\n|---|---|\n| a \\| b | pipes |');
    expect(out).toBe('*Item 1*\n- Cmd: a | b\n- Note: pipes');
  });

  it('surrounding whitespace in cells is trimmed', () => {
    expect(convert('|  A  |   B |\n|---|---|\n|   1 | 2   |')).toBe('*Item 1*\n- A: 1\n- B: 2');
  });
});

describe('markdownToWhatsapp — pipeline neighbours', () => {
  it('Markdown inside a cell is still converted', () => {
    const out = convert('| Item | Note |\n|---|---|\n| **Tea** | ~~gone~~ |');
    expect(out).toBe('*Item 1*\n- Item: *Tea*\n- Note: ~gone~');
  });

  it('a link inside a cell collapses to its URL', () => {
    const out = convert('| Doc |\n|---|\n| [read](https://example.com/d) |');
    expect(out).toBe('*Item 1*\n- Doc: https://example.com/d');
  });

  it('inline code inside a cell survives intact', () => {
    const out = convert('| Cmd |\n|---|\n| `npm i` |');
    expect(out).toBe('*Item 1*\n- Cmd: `npm i`');
  });

  it('a table between paragraphs keeps both, separated by one blank line', () => {
    const out = convert(`Before\n\n${TABLE}\n\nAfter`);
    expect(out.startsWith('Before\n\n*Item 1*')).toBe(true);
    expect(out.endsWith('- Stock: 3\n\nAfter')).toBe(true);
    expect(/\n{3,}/.test(out)).toBe(false);
  });

  it('a table inside a fenced code block is left as source', () => {
    const md = '```md\n| A |\n|---|\n| 1 |\n```';
    expect(convert(md)).toBe(md);
  });
});

describe('markdownToWhatsapp — everything outside tables is unchanged', () => {
  it('headings, emphasis, lists and quotes are unaffected', () => {
    const md = [
      '# Title',
      '',
      'Some **bold** and *italic* and ~~struck~~ text.',
      '',
      '* one',
      '+ two',
      '',
      '> quoted',
    ].join('\n');
    // The two blank lines that disappear are pre-existing pipeline
    // quirks (QUIRKS.md #1/#2), pinned here so a future rule change is a
    // diff, not a surprise.
    expect(convert(md)).toBe(
      [
        '*Title*',
        'Some *bold* and _italic_ and ~struck~ text.',
        '',
        '- one',
        '- two',
        'quoted',
      ].join('\n'),
    );
  });

  it('images and inline HTML are still stripped', () => {
    expect(convert('<div class="x">kept</div>\n\n![alt](a.png)').trim()).toBe('kept');
  });

  it('empty input converts to empty output', () => {
    expect(convert('')).toBe('');
  });
});

describe('markdownToWhatsapp — Toolkit additions', () => {
  it('task list checkboxes become Unicode boxes', () => {
    expect(convert('- [ ] todo\n- [x] done')).toBe('- ☐ todo\n- ☑ done');
  });

  it('links collapse to bare URLs; angle-bracket autolinks unwrap to bare URLs', () => {
    expect(convert('See [docs](https://example.com) now')).toBe('See https://example.com now');
    expect(convert('<https://example.com/a>')).toBe('https://example.com/a');
  });

  it('preserves angle-bracket autolinks in prose and tables while leaving code spans and fenced blocks byte-identical', () => {
    expect(convert('see <https://example.com> now')).toBe('see https://example.com now');
    expect(convert('contact <mailto:a@b.co> today')).toBe('contact mailto:a@b.co today');
    expect(convert('visit <http://example.com/p?a=1&b=2> now')).toBe(
      'visit http://example.com/p?a=1&b=2 now',
    );
    expect(convert('| Link | Mail |\n|---|---|\n| <https://example.com> | <mailto:a@b.co> |')).toBe(
      '*Item 1*\n- Link: https://example.com\n- Mail: mailto:a@b.co',
    );
    expect(convert('`<https://example.com>` and `<mailto:a@b.co>`')).toBe(
      '`<https://example.com>` and `<mailto:a@b.co>`',
    );
    const fenced = '```\n<https://example.com>\n<mailto:a@b.co>\n```';
    expect(convert(fenced)).toBe(fenced);
    expect(convert('<div class="x"><https://example.com></div>')).toBe('https://example.com');
  });

  it('reference-style links keep their text', () => {
    expect(convert('Read [the guide][g]\n\n[g]: https://example.com')).toBe('Read the guide');
  });

  it('oversized input throws LIMIT_EXCEEDED before processing', () => {
    expect(() =>
      markdownToWhatsapp('x'.repeat(1000), { rowLabel: label, maxChars: 500 }),
    ).toThrowError(expect.objectContaining({ code: 'LIMIT_EXCEEDED' }));
  });

  it('Arabic documents with Arabic row labels are locale-neutral end to end', () => {
    const ar = [
      '# التقرير',
      '',
      '| المنتج | السعر |',
      '|---|---|',
      '|قمح | ١٠٠ |',
      '| أرز | ٢٥٠ |',
    ].join('\n');
    const out = markdownToWhatsapp(ar, { rowLabel: (n) => `البند ${n}` });
    expect(out).toContain('*التقرير*');
    expect(out).toContain('*البند 1*\n- المنتج: قمح\n- السعر: ١٠٠');
    expect(out).toContain('*البند 2*');
    expect(out).not.toMatch(/Item/);
  });

  it('rejects non-string md, malformed options, null fields, and non-integer limits with INVALID_INPUT', () => {
    for (const bad of [null, undefined, 42, {}]) {
      expect(() => markdownToWhatsapp(bad as never)).toThrowError(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      );
    }
    expect(() => markdownToWhatsapp('x', 'bad' as never)).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => markdownToWhatsapp('x', { maxChars: 1.5 })).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => markdownToWhatsapp('x', { maxOutputChars: 1.5 })).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => markdownToWhatsapp('', { maxChars: null as never })).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => markdownToWhatsapp('', { maxOutputChars: null as never })).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => markdownToWhatsapp('', { rowLabel: null as never })).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => markdownToWhatsapp('', { limits: null as never })).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    for (const bad of [
      Object.create(null),
      JSON.parse('{"toString":{},"valueOf":{}}'),
      {
        get toString(): never {
          throw new TypeError('hostile');
        },
      },
    ]) {
      expect(() => markdownToWhatsapp('x', { maxChars: bad as never })).toThrowError(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      );
      expect(() => markdownToWhatsapp('x', { maxOutputChars: bad as never })).toThrowError(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      );
    }
  });

  it('accounts exact code-placeholder and whitespace-collapsed output lengths against maxOutputChars', () => {
    expect(markdownToWhatsapp('`hi`', { maxOutputChars: 4 })).toBe('`hi`');
    expect(() => markdownToWhatsapp('`hi`', { maxOutputChars: 3 })).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
    expect(markdownToWhatsapp('\n\n\n`hi`\n\n\n', { maxOutputChars: 4 })).toBe('`hi`');
    expect(markdownToWhatsapp('```\na\n\n\nb\n```', { maxOutputChars: 12 })).toBe(
      '```\na\n\nb\n```',
    );
    expect(() => markdownToWhatsapp('```\na\n\n\nb\n```', { maxOutputChars: 11 })).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
  });

  it('supports options.limits and merges with legacy maxChars/maxOutputChars via Math.min', () => {
    expect(() => markdownToWhatsapp('hello', { limits: { maxInputChars: 4 } })).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
    expect(markdownToWhatsapp('hello', { limits: { maxInputChars: 5 } })).toBe('hello');
    expect(() =>
      markdownToWhatsapp('hello', { maxChars: 10, limits: { maxInputChars: 4 } }),
    ).toThrowError(expect.objectContaining({ code: 'LIMIT_EXCEEDED' }));
    expect(() =>
      markdownToWhatsapp('hello', { maxChars: 4, limits: { maxInputChars: 10 } }),
    ).toThrowError(expect.objectContaining({ code: 'LIMIT_EXCEEDED' }));

    expect(() => markdownToWhatsapp('hello', { limits: { maxOutputChars: 4 } })).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
    expect(markdownToWhatsapp('hello', { limits: { maxOutputChars: 5 } })).toBe('hello');
    expect(() =>
      markdownToWhatsapp('hello', { maxOutputChars: 10, limits: { maxOutputChars: 4 } }),
    ).toThrowError(expect.objectContaining({ code: 'LIMIT_EXCEEDED' }));
    expect(() =>
      markdownToWhatsapp('hello', { maxOutputChars: 4, limits: { maxOutputChars: 10 } }),
    ).toThrowError(expect.objectContaining({ code: 'LIMIT_EXCEEDED' }));
  });
});
