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

describe('markdownToWhatsapp — mode: "chat" (Levix markdownParser parity)', () => {
  const format = (md: string) =>
    markdownToWhatsapp(md, {
      mode: 'chat',
      rowLabel: (n) => `Item ${n}`,
      columnLabel: (n) => `Column ${n}`,
    });

  it('formats WhatsApp styles without corrupting literal content', () => {
    for (const [input, output] of [
      ['**Bold** __Italic__ ~~Strike~~', '*Bold* _Italic_ ~Strike~'],
      ['***Both*** ___Both___', '*_Both_* *_Both_*'],
      ['**عريض** __مائل__', '*عريض* _مائل_'],
      [
        '*Already bold* _already italic_ ~already struck~',
        '*Already bold* _already italic_ ~already struck~',
      ],
      ['**Bold _and italic_**', '*Bold _and italic_*'],
      ['my__file__name and __italic__', 'my__file__name and _italic_'],
      ['# **Title** ###\n\nParagraph', '*Title*\n\nParagraph'],
      ['Title\n=====\n\n---', '*Title*\n\n──────────'],
      ['# Be **kind** now', '*Be kind now*'],
      ['This is not # a heading', 'This is not # a heading'],
      ['- One\n  + Nested\n* Two\n2) Next', '• One\n  • Nested\n• Two\n2. Next'],
      ['- [x] Done\n- [ ] Waiting\n> Quote', '☑ Done\n☐ Waiting\n> Quote'],
      ['- - -\n\n* * *', '──────────\n\n──────────'],
      ['', ''],
      ['\x00WA0\x00 **real**', '\x00WA0\x00 *real*'],
      ['**hello**\r\n\r\n__world__', '*hello*\n\n_world_'],
      ['\\*literal\\* and \\_kept\\_', '*literal* and _kept_'],
    ] as const) {
      expect(format(input), JSON.stringify(input)).toBe(output);
    }
  });

  it('retains code, links, images, and bare URLs intact', () => {
    for (const [input, output] of [
      ['`**raw** | __id__` **outside**', '`**raw** | __id__` *outside*'],
      [
        "```js\nconst x = '**raw**';\n  x += 1;\n```\n**outside**",
        "```\nconst x = '**raw**';\n  x += 1;\n```\n*outside*",
      ],
      ['~~~python\n# raw\n**raw**\n~~~', '```\n# raw\n**raw**\n```'],
      ['```js\n**unfinished code**', '```\n**unfinished code**\n```'],
      ['``a `tick` and **raw**``', '```a `tick` and **raw**```'],
      ['https://example.com/a__b__c?q=**raw**', 'https://example.com/a__b__c?q=**raw**'],
      [
        '[**Docs**](https://example.com/a_(b)) and [Other](https://example.com/c_d)',
        '*Docs*: https://example.com/a_(b) and Other: https://example.com/c_d',
      ],
      ['[Docs](<https://example.com/a_b> "Title")', 'Docs: https://example.com/a_b'],
      ['![A chart](https://example.com/chart.png)', 'A chart: https://example.com/chart.png'],
      ['[https://example.com](https://example.com)', 'https://example.com'],
      ['[broken](missing', '[broken](missing'],
      ['**https://example.com/a_b**', '*https://example.com/a_b*'],
      ['`literal | pipe`', '`literal | pipe`'],
      [
        'HTTPS://example.com/__path__ www.example.com/__file__',
        'HTTPS://example.com/__path__ www.example.com/__file__',
      ],
      ['[`fn()`](https://example.com/a_b)', '`fn()`: https://example.com/a_b'],
    ] as const) {
      expect(format(input), JSON.stringify(input)).toBe(output);
    }
  });

  it('renders card tables, stays idempotent, and handles edge cases', () => {
    const table =
      '| **Name** | Role | City |\n| :--- | ---: | :---: |\n| **Alice** | Admin | Cairo |\n| Bob | Member | Alexandria |';
    expect(format(table)).toBe(
      '📋 *Alice*\n  • *Role:* Admin\n  • *City:* Cairo\n\n📋 *Bob*\n  • *Role:* Member\n  • *City:* Alexandria',
    );
    expect(format(format(table))).toBe(format(table));
    expect(format('Name | Role\n--- | ---\nAlice | Admin')).toBe('📋 *Alice*\n  • *Role:* Admin');
    expect(format('Name | Value\n--- | ---\nA\\|B | `x|y`')).toBe('📋 *A|B*\n  • *Value:* `x|y`');
    expect(format('| Name | Value |\n| --- | --- |\n| A | |')).toBe('📋 *A*\n  • *Value:* —');
    expect(format('| Name |\n| --- |\n| Alice |\n| Bob |')).toBe('*Name*\n• Alice\n• Bob');
    expect(format('| Name | Value |\n| --- | --- |')).toBe('*Name* · *Value*');
    expect(format('| Name | **Role** |\n| --- | --- |\n| A | **Admin** |')).toBe(
      '📋 *A*\n  • *Role:* *Admin*',
    );
    expect(format('Name | Value\n--- | ---\nA | first<br>second')).toBe(
      '📋 *A*\n  • *Value:* first\n    second',
    );
    expect(format('Use A | B\nThis is normal prose.')).toBe('Use A | B\nThis is normal prose.');
    expect(format('A | B\n--- | nonsense\n1 | 2')).toBe('A | B\n--- | nonsense\n1 | 2');

    const twoTables = format('A | B\n--- | ---\nx | y\nC | D\n--- | ---\nz | w');
    expect(twoTables).toContain('*B:* y');
    expect(twoTables).toContain('*D:* w');

    expect(format('A | B\n--- | ---\nx | y | z')).toBe('📋 *x*\n  • *B:* y\n  • *Column 3:* z');
    expect(
      markdownToWhatsapp('| A | B |\n| --- | --- |\n| | value |', {
        mode: 'chat',
        rowLabel: (n) => `عنصر ${n}`,
      }),
    ).toContain('عنصر 1');

    // Locale-neutral default labels when rowLabel/columnLabel omitted.
    expect(markdownToWhatsapp('| A | B |\n| --- | --- |\n| | y | z |', { mode: 'chat' })).toBe(
      '📋 *#1*\n  • *B:* y\n  • *#3:* z',
    );

    const codeTable = `\`\`\`\n${table}\n\`\`\``;
    expect(format(codeTable)).toBe(codeTable);
  });

  it('supports orthogonal options, enforces budgets, and validates invalid option values', () => {
    expect(markdownToWhatsapp('---', { mode: 'chat', horizontalRule: '---' })).toBe('---');
    expect(
      markdownToWhatsapp('| Name | Val |\n| --- | --- |\n| A | |', {
        mode: 'chat',
        cardPrefix: '',
        emptyCell: 'N/A',
      }),
    ).toBe('*A*\n  • *Val:* N/A');
    expect(
      markdownToWhatsapp('| Name | Role |\n| --- | --- |\n| Alice | Admin |', {
        mode: 'chat',
        tableStyle: 'blocks',
        rowLabel: (n) => `Row ${n}`,
      }),
    ).toBe('\n*Row 1*\n• Name: Alice\n• Role: Admin\n');
    expect(
      markdownToWhatsapp('| Name | Role |\n| --- | --- |\n| Alice | Admin |', {
        tableStyle: 'cards',
      }),
    ).toBe('📋 *Alice*\n  • *Role:* Admin');

    // Output budget checked during card-table expansion and placeholder restore.
    expect(() =>
      markdownToWhatsapp('| Name | Role |\n| --- | --- |\n| Alice | Admin |', {
        mode: 'chat',
        maxOutputChars: 10,
      }),
    ).toThrowError(expect.objectContaining({ code: 'LIMIT_EXCEEDED' }));
    expect(() =>
      markdownToWhatsapp('`1234567890`', { mode: 'chat', maxOutputChars: 10 }),
    ).toThrowError(expect.objectContaining({ code: 'LIMIT_EXCEEDED' }));

    // Invalid additive options throw INVALID_INPUT.
    expect(() => markdownToWhatsapp('x', { mode: 'other' as never })).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => markdownToWhatsapp('x', { tableStyle: 'grid' as never })).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => markdownToWhatsapp('x', { columnLabel: 'col' as never })).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => markdownToWhatsapp('x', { horizontalRule: 1 as never })).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => markdownToWhatsapp('x', { cardPrefix: null as never })).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => markdownToWhatsapp('x', { emptyCell: 0 as never })).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => markdownToWhatsapp(null as never, { mode: 'chat' })).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });
});

describe('markdownToWhatsapp on long blank runs', () => {
  const blanks = '\t'.repeat(40_000);
  it.each([`|${blanks}x`, `${blanks}|a`, `| a |\n|---${blanks}x`, `# a${blanks}b`])(
    'finishes in linear time',
    (input) => {
      const started = Date.now();
      markdownToWhatsapp(input, { mode: 'chat', tableStyle: 'cards' });
      expect(Date.now() - started).toBeLessThan(500);
    },
  );
  it('keeps heading text and closing hashes as before', () => {
    expect(markdownToWhatsapp('## Title ##  ', { mode: 'chat' })).toBe('*Title*');
    expect(markdownToWhatsapp('# C#', { mode: 'chat' })).toBe('*C#*');
  });
});
