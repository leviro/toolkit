import { describe, expect, it } from 'vitest';
import { parseCsv, serializeCsv } from '../src/csv.js';

describe('parseCsv — Toolbay DataConverter parity', () => {
  it('parses a simple table with the first row as header', () => {
    expect(parseCsv('id,name\n1,Ali\n2,Sara')).toEqual([
      { id: '1', name: 'Ali' },
      { id: '2', name: 'Sara' },
    ]);
  });

  it('handles quoted fields with embedded commas', () => {
    expect(parseCsv('id,name\n1,"Ali, A"')).toEqual([{ id: '1', name: 'Ali, A' }]);
  });

  it('handles "" escapes inside quoted fields', () => {
    expect(parseCsv('a\n"x""y"')).toEqual([{ a: 'x"y' }]);
  });

  it('handles multiline quoted records', () => {
    expect(parseCsv('name,note\nAli,"line1\nline2"')).toEqual([
      { name: 'Ali', note: 'line1\nline2' },
    ]);
  });

  it('normalises \\r\\n and bare \\r line endings to \\n', () => {
    expect(parseCsv('a,b\r\n1,2\r\n3,4')).toEqual([
      { a: '1', b: '2' },
      { a: '3', b: '4' },
    ]);
    expect(parseCsv('a,b\r1,2')).toEqual([{ a: '1', b: '2' }]);
  });

  it('fills missing trailing cells with empty strings', () => {
    expect(parseCsv('a,b,c\n1')).toEqual([{ a: '1', b: '', c: '' }]);
  });

  it('duplicate headers: last value wins (Object.fromEntries semantics)', () => {
    expect(parseCsv('id,id\n1,2')).toEqual([{ id: '2' }]);
  });

  it('drops single-empty-cell rows (trailing newline handling)', () => {
    expect(parseCsv('a,b\n1,2\n')).toEqual([{ a: '1', b: '2' }]);
    // A fully empty middle row is dropped by Toolbay's row filter too.
    expect(parseCsv('a,b\n\n1,2')).toEqual([{ a: '1', b: '2' }]);
  });

  it('Toolbay quote-state-machine quirk: a quote anywhere toggles quoted mode', () => {
    // RFC 4180 says quotes are special only at field start; Toolbay's state
    // machine toggles on ANY unquoted `"`. `a"b"c,d` → header `abc`,`d`.
    expect(parseCsv('a"b"c,d\nx,y')).toEqual([{ abc: 'x', d: 'y' }]);
    // An unclosed quote swallows the rest of the document, newlines included.
    expect(parseCsv('a"b,c\nx,y')).toEqual([]);
  });

  it('strips a leading BOM (toolkit fix — Excel exports arrive BOM-prefixed)', () => {
    // Toolbay produced the header "\uFEFFid" here.
    expect(parseCsv('\uFEFFid,name\n1,x')).toEqual([{ id: '1', name: 'x' }]);
  });

  it('supports Arabic and unicode cells verbatim', () => {
    expect(parseCsv('اسم,مدينة\nأحمد,القاهرة')).toEqual([{ اسم: 'أحمد', مدينة: 'القاهرة' }]);
    expect(parseCsv('country,city\n日本,大阪')).toEqual([{ country: '日本', city: '大阪' }]);
  });

  it('supports custom single-character delimiters', () => {
    expect(parseCsv('a;b\n1;2', { delimiter: ';' })).toEqual([{ a: '1', b: '2' }]);
    expect(parseCsv('a\tb\n1\t2', { delimiter: '\t' })).toEqual([{ a: '1', b: '2' }]);
  });

  it('returns [] for empty or header-only input', () => {
    expect(parseCsv('')).toEqual([]);
    expect(parseCsv('a,b')).toEqual([]);
  });

  it('rejects bad delimiters', () => {
    expect(() => parseCsv('a', { delimiter: '' })).toThrow(/delimiter/);
    expect(() => parseCsv('a', { delimiter: 'ab' })).toThrow(/delimiter/);
    expect(() => parseCsv('a', { delimiter: '\n' })).toThrow(/delimiter/);
  });
});

describe('parseCsv — limits', () => {
  it('enforces the record budget', () => {
    const csv = `a\n${Array.from({ length: 50 }, (_, i) => String(i)).join('\n')}`;
    expect(() => parseCsv(csv, { limits: { maxRecords: 10 } })).toThrow(/records/);
    expect(parseCsv(csv, { limits: { maxRecords: 50 } })).toHaveLength(50);
  });

  it('enforces the column budget', () => {
    const csv = `${Array.from({ length: 50 }, (_, i) => `c${i}`).join(',')}\n1`;
    expect(() => parseCsv(csv, { limits: { maxColumns: 10 } })).toThrow(/columns/);
  });

  it('enforces the input budget', () => {
    expect(() => parseCsv(`a\n${'x'.repeat(500)}`, { limits: { maxInputChars: 100 } })).toThrow(
      /exceeds/,
    );
  });

  it('enforces maxColumns on every row, not just the header (incrementally)', () => {
    // A wide row AFTER a valid header: the old post-scan check only looked
    // at the header; the budget now stops the scan mid-stream.
    const wide = Array.from({ length: 20 }, (_, i) => `c${i}`).join(',');
    expect(() => parseCsv(`a,b\n1,2\n${wide}`, { limits: { maxColumns: 10 } })).toThrow(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
  });

  it('enforces the cell (maxNodes) budget incrementally', () => {
    // 100 rows × 10 columns + header = 1001 cells; a 500-cell budget must
    // throw while scanning, before the record objects are allocated.
    const body = Array.from({ length: 100 }, (_, r) =>
      Array.from({ length: 10 }, (_, c) => `${r}${c}`).join(','),
    ).join('\n');
    expect(() => parseCsv(`a,b,c,d,e,f,g,h,i,j\n${body}`, { limits: { maxNodes: 500 } })).toThrow(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
    // The same CSV fits a generous budget and keeps Toolbay semantics.
    expect(parseCsv(`a,b,c,d,e,f,g,h,i,j\n${body}`, { limits: { maxNodes: 2000 } })).toHaveLength(
      100,
    );
  });

  it('charges maxNodes against the EXPANDED records, missing cells included', () => {
    // REGRESSION (acceptance): every record materialises one entry per
    // HEADER column — missing trailing cells become ''. Charging raw row
    // length let a table of short rows slip past the budget: raw rows here
    // are 1 cell each (301 total), but the expansion is
    // 100 (header) + 300×100 = 30,100 cells.
    const header = Array.from({ length: 100 }, (_, i) => `h${i}`).join(',');
    const body = Array.from({ length: 300 }, () => 'x').join('\n');
    const csv = `${header}\n${body}`;
    expect(() => parseCsv(csv, { limits: { maxNodes: 5000 } })).toThrow(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
    // Above the expanded count the same document parses, with the missing
    // cells present as empty strings (Toolbay semantics unchanged).
    const recs = parseCsv(csv, { limits: { maxNodes: 40_000 } });
    expect(recs).toHaveLength(300);
    expect(Object.keys(recs[0] ?? {})).toHaveLength(100);
    expect(recs[0]?.h0).toBe('x');
    expect(recs[0]?.h99).toBe('');
  });
});

describe('serializeCsv — Toolbay parity + spreadsheet safety', () => {
  it('writes the header as the union of keys in first-seen order', () => {
    expect(
      serializeCsv([
        { a: 1, b: 2 },
        { b: 3, c: 4 },
      ]),
    ).toBe('a,b,c\n1,2,\n,3,4');
  });

  it('maps null/undefined cells to empty strings', () => {
    expect(serializeCsv([{ a: null, b: undefined, c: 0 }])).toBe('a,b,c\n,,0');
  });

  it('stringifies nested objects/arrays as JSON cells', () => {
    expect(serializeCsv([{ a: { x: 1 } }])).toBe('a\n"{""x"":1}"');
    expect(serializeCsv([{ a: [1, 2] }])).toBe('a\n"[1,2]"');
  });

  it('quotes fields containing commas, quotes, or newlines with "" escapes', () => {
    expect(serializeCsv([{ a: 'x,y' }])).toBe('a\n"x,y"');
    expect(serializeCsv([{ a: 'x"y' }])).toBe('a\n"x""y"');
    expect(serializeCsv([{ a: 'x\ny' }])).toBe('a\n"x\ny"');
  });

  it('quotes bare \\r too (toolkit fix — strict readers break on unquoted CR)', () => {
    expect(serializeCsv([{ a: 'x\ry' }])).toBe('a\n"x\ry"');
  });

  it('neutralises formula-triggering cells by default (OWASP)', () => {
    // '=SUM(1,2)' contains a comma, so it is quoted AFTER neutralisation.
    expect(serializeCsv([{ a: '=SUM(1,2)', b: '+cmd', c: '-1', d: '@x', e: 'safe' }])).toBe(
      "a,b,c,d,e\n\"'=SUM(1,2)\",'+cmd,'-1,'@x,safe",
    );
  });

  it('opting out gives Toolbay byte-parity output', () => {
    expect(serializeCsv([{ a: '=SUM(1)', b: -5 }], { neutralizeFormulas: false })).toBe(
      'a,b\n=SUM(1),-5',
    );
  });

  it('leaves mid-string formula characters alone', () => {
    expect(serializeCsv([{ a: 'x=1' }])).toBe('a\nx=1');
  });

  it('serializes a bare object or scalar', () => {
    expect(serializeCsv({ a: 1 })).toBe('a\n1');
    expect(serializeCsv([7])).toBe('7');
    expect(serializeCsv([])).toBe('');
  });

  it('round-trips through parseCsv', () => {
    const rows = [
      { id: '1', name: 'Ali, A' },
      { id: '2', name: 'multi\nline' },
    ];
    expect(parseCsv(serializeCsv(rows))).toEqual(rows);
  });

  it('honours delimiter and lineEnding options', () => {
    expect(serializeCsv([{ a: 1, b: 2 }], { delimiter: ';', lineEnding: '\r\n' })).toBe(
      'a;b\r\n1;2',
    );
  });

  it('enforces the record and output budgets', () => {
    const rows = Array.from({ length: 50 }, (_, i) => ({ a: i }));
    expect(() => serializeCsv(rows, { limits: { maxRecords: 10 } })).toThrow(/records/);
    expect(() => serializeCsv(rows, { limits: { maxOutputChars: 20 } })).toThrow(/output/);
  });

  it('neutralises formula-triggering HEADERS by default (toolkit fix)', () => {
    // The header row is a row like any other: a `=CMD()` key must not become
    // a formula in the consumer's spreadsheet.
    expect(serializeCsv([{ '=CMD()': 1 }])).toBe("'=CMD()\n1");
    expect(serializeCsv([{ '=CMD()': 1 }], { neutralizeFormulas: false })).toBe('=CMD()\n1');
  });

  it('quotes headers containing the delimiter, quotes, or newlines', () => {
    expect(serializeCsv([{ 'a,b': 1 }])).toBe('"a,b"\n1');
    expect(serializeCsv([{ 'a"b': 1 }])).toBe('"a""b"\n1');
    expect(serializeCsv([{ 'a\nb': 1 }])).toBe('"a\nb"\n1');
    // Custom delimiter: the delimiter forces quoting in headers too.
    expect(serializeCsv([{ 'a;b': 1, c: 2 }], { delimiter: ';' })).toBe('"a;b";c\n1;2');
  });

  it('the quote set follows the delimiter (toolkit fix)', () => {
    // ';'-delimited output: a value with ';' MUST be quoted (it would split
    // the field), and a ',' must NOT be (it is not the delimiter any more).
    expect(serializeCsv([{ a: 'x;y' }], { delimiter: ';' })).toBe('a\n"x;y"');
    expect(serializeCsv([{ a: 'x,y' }], { delimiter: ';' })).toBe('a\nx,y');
    // Round-trips through the parser with the same delimiter.
    const rows = [
      { a: 'x;y', b: 'p,q' },
      { a: 'q"r', b: 's;t' },
    ];
    expect(parseCsv(serializeCsv(rows, { delimiter: ';' }), { delimiter: ';' })).toEqual(rows);
  });

  it('enforces maxColumns on the header key union', () => {
    const row: Record<string, number> = {};
    for (let i = 0; i < 50; i++) row[`k${i}`] = i;
    expect(() => serializeCsv([row], { limits: { maxColumns: 10 } })).toThrow(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
  });

  it('charges the output budget per cell DURING construction', () => {
    // An object cell amplifies via JSON.stringify + quote escaping; the
    // charge must stop serialization instead of allocating the whole
    // amplified output and checking after the fact.
    const big = { pad: 'x'.repeat(5000) };
    expect(() => serializeCsv([big, big, big], { limits: { maxOutputChars: 1000 } })).toThrow(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
    // A realistic budget passes.
    expect(serializeCsv([{ a: { pad: 'x'.repeat(100) } }])).toContain('pad');
  });
});
