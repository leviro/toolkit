import { assertOfficeArchive, ToolkitError, XLSX_REQUIRED_ENTRIES } from '@leviro/toolkit-core';
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { buildXlsx, parseXlsx } from '../src/xlsx.js';

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

/** Hand-build a minimal XLSX around custom parts (shared strings, styles). */
function makeXlsx(parts: Record<string, string>): Uint8Array {
  return zipSync(
    Object.fromEntries(Object.entries(parts).map(([name, xml]) => [name, strToU8(XML_HEAD + xml)])),
    { mtime: new Date(Date.UTC(2020, 0, 1)), level: 6 },
  );
}

const WORKBOOK =
  '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
  '<sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>';
const WB_RELS =
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
  '</Relationships>';
const CONTENT_TYPES =
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/></Types>';
const ROOT_RELS =
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
  '</Relationships>';

function baseParts(sheetXml: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    '[Content_Types].xml': CONTENT_TYPES,
    '_rels/.rels': ROOT_RELS,
    'xl/workbook.xml': WORKBOOK,
    'xl/_rels/workbook.xml.rels': WB_RELS,
    'xl/worksheets/sheet1.xml': sheetXml,
    ...extra,
  };
}

describe('buildXlsx → parseXlsx round-trip', () => {
  it('round-trips strings, numbers, unicode and empty cells', async () => {
    const columns = ['name', 'qty', 'notes'];
    const rows = [
      ['أحمد', 42, 'hello & <world> "quoted"'],
      ['Bob', 3.5, ''],
      ['', 0, 'line\nbreak'],
    ];
    const bytes = buildXlsx(columns, rows);
    const parsed = await parseXlsx(bytes);
    expect(parsed.sheetNames).toEqual(['Sheet1']);
    expect(parsed.columns).toEqual(columns);
    expect(parsed.rows).toHaveLength(3);
    expect(parsed.rows[0]).toEqual({ name: 'أحمد', qty: '42', notes: 'hello & <world> "quoted"' });
    expect(parsed.rows[1]).toEqual({ name: 'Bob', qty: '3.5', notes: '' });
    expect(parsed.rows[2]).toEqual({ name: '', qty: '0', notes: 'line\nbreak' });
  });

  it('emits a structurally valid office archive', () => {
    const bytes = buildXlsx(['a'], [['1']]);
    expect(() => assertOfficeArchive(bytes, 'spreadsheet', XLSX_REQUIRED_ENTRIES)).not.toThrow();
  });

  it('is deterministic (fixed ZIP timestamps)', () => {
    const a = buildXlsx(['a', 'b'], [['1', '2']]);
    const b = buildXlsx(['a', 'b'], [['1', '2']]);
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  });

  it('neutralises formula-triggering cells by default, and keeps them when asked', async () => {
    const evil = ['=SUM(A1:A9)', '+cmd', '-cmd', '@cmd', '\tcmd', '\rcmd', 'safe'];
    const parsed = await parseXlsx(
      buildXlsx(
        ['x'],
        evil.map((v) => [v]),
      ),
    );
    expect(parsed.rows.map((r) => r.x)).toEqual([
      "'=SUM(A1:A9)",
      "'+cmd",
      "'-cmd",
      "'@cmd",
      "'\tcmd",
      "'\rcmd",
      'safe',
    ]);
    const raw = await parseXlsx(
      buildXlsx(
        ['x'],
        evil.map((v) => [v]),
        { neutralizeFormulas: false },
      ),
    );
    expect(raw.rows[0]?.x).toBe('=SUM(A1:A9)');
  });

  it('sanitises sheet names', async () => {
    const bytes = buildXlsx(['a'], [['1']], {
      sheetName: 'we[ird]:*?/\\name-that-is-way-too-long-for-excel-limit',
    });
    const parsed = await parseXlsx(bytes);
    expect(parsed.sheetNames[0]).not.toMatch(/[[\]:*?/\\]/);
    expect((parsed.sheetNames[0] ?? '').length).toBeLessThanOrEqual(31);
  });
});

describe('parseXlsx — reader semantics and adversarial input', () => {
  it('reads shared strings, formula cached results and booleans', async () => {
    const sheet =
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>' +
      '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><f>1+1</f><v>2</v></c></row>' +
      '<row r="3"><c r="A3" t="b"><v>1</v></c><c r="B3" t="e"><v>#REF!</v></c></row>' +
      '</sheetData></worksheet>';
    const shared =
      '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<si><t>name</t></si><si><t>value</t></si><si><t>أحمد</t></si></sst>';
    const parsed = await parseXlsx(makeXlsx(baseParts(sheet, { 'xl/sharedStrings.xml': shared })));
    expect(parsed.columns).toEqual(['name', 'value']);
    expect(parsed.rows[0]).toEqual({ name: 'أحمد', value: '2' });
    expect(parsed.rows[1]).toEqual({ name: 'TRUE', value: '#REF!' });
  });

  it('converts date-formatted serials, leaving unformatted numbers alone', async () => {
    const sheet =
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
      '<row r="1"><c r="A1" t="inlineStr"><is><t>builtin</t></is></c><c r="B1" t="inlineStr"><is><t>custom</t></is></c><c r="C1" t="inlineStr"><is><t>plain</t></is></c></row>' +
      '<row r="2"><c r="A2" s="1"><v>45658</v></c><c r="B2" s="2"><v>45658.75</v></c><c r="C2"><v>45658</v></c></row>' +
      '</sheetData></worksheet>';
    const styles =
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/></numFmts>' +
      '<cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/></cellXfs></styleSheet>';
    const parsed = await parseXlsx(makeXlsx(baseParts(sheet, { 'xl/styles.xml': styles })));
    // 45658 = 2025-01-01 (post-1900 path); time discarded, .
    expect(parsed.rows[0]).toEqual({ builtin: '2025-01-01', custom: '2025-01-01', plain: '45658' });
  });

  it('keeps the header semantics: first position wins, last mapping wins', async () => {
    const sheet =
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
      '<row r="1"><c r="A1" t="inlineStr"><is><t>dup</t></is></c><c r="B1" t="inlineStr"><is><t>other</t></is></c><c r="C1" t="inlineStr"><is><t>dup</t></is></c></row>' +
      '<row r="2"><c r="A2" t="inlineStr"><is><t>a</t></is></c><c r="B2" t="inlineStr"><is><t>b</t></is></c><c r="C2" t="inlineStr"><is><t>c</t></is></c></row>' +
      '</sheetData></worksheet>';
    const parsed = await parseXlsx(makeXlsx(baseParts(sheet)));
    expect(parsed.columns).toEqual(['dup', 'other']);
    // The LAST column named "dup" (C) wins the mapping —
    // headerByCol.set behaviour, pinned here.
    expect(parsed.rows[0]).toEqual({ dup: 'c', other: 'b' });
  });

  it('rejects non-ZIP input with a typed error pointing at toolkit-data', async () => {
    const csv = strToU8('a,b\n1,2\n');
    await expect(parseXlsx(csv)).rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT' });
  });

  it('rejects a decompression bomb via the central-directory guard', async () => {
    // 2 MB of zeros deflate to a few KB: ratio >> 200:1.
    const bomb = zipSync(
      {
        '[Content_Types].xml': strToU8(CONTENT_TYPES),
        '_rels/.rels': strToU8(ROOT_RELS),
        'xl/workbook.xml': strToU8(WORKBOOK),
        'xl/evil.xml': new Uint8Array(2 * 1024 * 1024),
      },
      { level: 9 },
    );
    await expect(parseXlsx(bomb)).rejects.toMatchObject({ code: 'ARCHIVE_BOMB' });
  });

  it('rejects Zip Slip entry paths', async () => {
    const slip = zipSync(
      {
        '[Content_Types].xml': strToU8(CONTENT_TYPES),
        '_rels/.rels': strToU8(ROOT_RELS),
        'xl/workbook.xml': strToU8(WORKBOOK),
        '../../evil.txt': strToU8('pwned'),
      },
      { level: 6 },
    );
    await expect(parseXlsx(slip)).rejects.toBeInstanceOf(ToolkitError);
  });

  it('rejects out-of-range shared string indexes', async () => {
    const sheet =
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
      '<row r="1"><c r="A1" t="s"><v>99</v></c></row></sheetData></worksheet>';
    const shared = '<sst><si><t>only</t></si></sst>';
    await expect(
      parseXlsx(makeXlsx(baseParts(sheet, { 'xl/sharedStrings.xml': shared }))),
    ).rejects.toMatchObject({ code: 'MALFORMED_INPUT' });
  });

  it('enforces row, cell and column budgets', async () => {
    const rows = Array.from({ length: 20 }, (_, i) => [String(i)]);
    expect(() => buildXlsx(['a'], rows, { limits: { maxRows: 10 } })).toThrow(/LIMIT|row limit/);
    await expect(
      parseXlsx(buildXlsx(['a'], rows), { limits: { maxRows: 5 } }),
    ).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    });
    await expect(
      parseXlsx(buildXlsx(['a'], rows), { limits: { maxCells: 10 } }),
    ).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    });
    await expect(
      parseXlsx(
        makeXlsx(
          baseParts(
            '<worksheet><sheetData><row r="1">' +
              Array.from(
                { length: 30 },
                (_, i) => `<c r="${String.fromCharCode(65 + (i % 26))}${i}"><v>${i}</v></c>`,
              ).join('') +
              '</row></sheetData></worksheet>',
          ),
        ),
        { limits: { maxColumns: 10 } },
      ),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
  });

  it('rejects junk limits with INVALID_INPUT', async () => {
    for (const bad of [
      1.5,
      0,
      -1,
      Number.MAX_SAFE_INTEGER + 2,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ]) {
      await expect(
        parseXlsx(buildXlsx(['a'], [['1']]), { limits: { maxRows: bad } }),
      ).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
    }
  });

  it('selects sheets by name and index', async () => {
    const bytes = buildXlsx(['a'], [['1']], { sheetName: 'Report' });
    const byName = await parseXlsx(bytes, { sheet: 'Report' });
    expect(byName.rows[0]?.a).toBe('1');
    await expect(parseXlsx(bytes, { sheet: 'Nope' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    const byIndex = await parseXlsx(bytes, { sheet: 0 });
    expect(byIndex.rows[0]?.a).toBe('1');
    await expect(parseXlsx(bytes, { sheet: 4 })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});

describe('parseXlsx & buildXlsx — hardening regression suite', () => {
  it('enforces maxCells on materialized sparse records before allocation', async () => {
    const cols = Array.from({ length: 50 }, (_, i) => `c${i}`);
    const headerRow = `<row r="1">${cols
      .map(
        (c, i) =>
          `<c r="${i < 26 ? String.fromCharCode(65 + i) : `A${String.fromCharCode(65 + i - 26)}`}1" t="inlineStr"><is><t>${c}</t></is></c>`,
      )
      .join('')}</row>`;
    // 20 sparse data rows with only 1 physical cell each -> 70 physical cells, 1050 materialized cells.
    const dataRows = Array.from(
      { length: 20 },
      (_, r) => `<row r="${r + 2}"><c r="A${r + 2}"><v>${r}</v></c></row>`,
    ).join('');
    const bytes = makeXlsx(
      baseParts(`<worksheet><sheetData>${headerRow}${dataRows}</sheetData></worksheet>`),
    );

    await expect(parseXlsx(bytes, { limits: { maxCells: 500 } })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    });
    await expect(parseXlsx(bytes, { limits: { maxCells: 1049 } })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    });
    const ok = await parseXlsx(bytes, { limits: { maxCells: 1050 } });
    expect(ok.rows).toHaveLength(20);
    expect(ok.rows[0]?.c0).toBe('0');
    expect(ok.rows[0]?.c49).toBe('');
  });

  it('handles special object property keys safely without prototype pollution', async () => {
    const sheet =
      '<worksheet><sheetData>' +
      '<row r="1">' +
      '<c r="A1" t="inlineStr"><is><t>__proto__</t></is></c>' +
      '<c r="B1" t="inlineStr"><is><t>constructor</t></is></c>' +
      '<c r="C1" t="inlineStr"><is><t>prototype</t></is></c>' +
      '<c r="D1" t="inlineStr"><is><t>toString</t></is></c>' +
      '<c r="E1" t="inlineStr"><is><t>hasOwnProperty</t></is></c>' +
      '<c r="F1" t="inlineStr"><is><t></t></is></c>' +
      '<c r="G1" t="inlineStr"><is><t>normal</t></is></c>' +
      '</row>' +
      '<row r="2">' +
      '<c r="A2" t="inlineStr"><is><t>p</t></is></c>' +
      '<c r="B2" t="inlineStr"><is><t>c</t></is></c>' +
      '<c r="C2" t="inlineStr"><is><t>pr</t></is></c>' +
      '<c r="D2" t="inlineStr"><is><t>ts</t></is></c>' +
      '<c r="E2" t="inlineStr"><is><t>ho</t></is></c>' +
      '<c r="F2" t="inlineStr"><is><t>ignored</t></is></c>' +
      '<c r="G2" t="inlineStr"><is><t>ok</t></is></c>' +
      '</row>' +
      '<row r="3"><c r="G3" t="inlineStr"><is><t>sparse</t></is></c></row>' +
      '</sheetData></worksheet>';
    const parsed = await parseXlsx(makeXlsx(baseParts(sheet)));
    expect(parsed.columns).toEqual([
      '__proto__',
      'constructor',
      'prototype',
      'toString',
      'hasOwnProperty',
      'normal',
    ]);
    const protoKey = '__proto__';
    const row0 = parsed.rows[0]!;
    expect(Object.getPrototypeOf(row0)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.hasOwn(row0, protoKey)).toBe(true);
    expect(row0[protoKey]).toBe('p');
    expect(Object.getOwnPropertyDescriptor(row0, protoKey)?.value).toBe('p');
    expect(Object.hasOwn(row0, 'constructor')).toBe(true);
    expect(row0.constructor).toBe('c');
    expect(Object.hasOwn(row0, 'prototype')).toBe(true);
    expect(row0.prototype).toBe('pr');
    expect(Object.hasOwn(row0, 'toString')).toBe(true);
    expect(row0.toString).toBe('ts');
    expect(Object.hasOwn(row0, 'hasOwnProperty')).toBe(true);
    expect(row0.hasOwnProperty).toBe('ho');
    expect(row0.normal).toBe('ok');
    expect(JSON.parse(JSON.stringify(row0))).toEqual({
      [protoKey]: 'p',
      constructor: 'c',
      prototype: 'pr',
      toString: 'ts',
      hasOwnProperty: 'ho',
      normal: 'ok',
    });

    const row1 = parsed.rows[1]!;
    expect(Object.hasOwn(row1, protoKey)).toBe(true);
    expect(row1[protoKey]).toBe('');
    expect(row1.normal).toBe('sparse');
  });

  it('handles self-closing rows, cells, values, text tags and single-quoted attrs', async () => {
    const sheet =
      '<worksheet><sheetData>' +
      "<row r='1'><c r='A1' t='inlineStr'><is><t>a</t></is></c><c r='B1' t='inlineStr'><is><t>b</t></is></c></row>" +
      "<row r='2'/>" +
      "<row r='3'><c r='A3'/><c r='B3' t='inlineStr'><is><t/></is></c></row>" +
      "<row r='4'><c r='A4'><v/></c><c r='B4' t='str'><v>x &amp; y</v></c></row>" +
      '</sheetData></worksheet>';
    const parsed = await parseXlsx(makeXlsx(baseParts(sheet)));
    expect(parsed.rows).toHaveLength(3);
    expect(parsed.rows[0]).toEqual({ a: '', b: '' });
    expect(parsed.rows[1]).toEqual({ a: '', b: '' });
    expect(parsed.rows[2]).toEqual({ a: '', b: 'x & y' });
  });

  it('bounds duplicate and empty headers via maxColumns and rejects malformed refs', async () => {
    const dupHeader =
      '<worksheet><sheetData><row r="1">' +
      Array.from(
        { length: 15 },
        (_, i) => `<c r="${String.fromCharCode(65 + i)}1"><v>dup</v></c>`,
      ).join('') +
      '</row></sheetData></worksheet>';
    await expect(
      parseXlsx(makeXlsx(baseParts(dupHeader)), { limits: { maxColumns: 10 } }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });

    const badRef =
      '<worksheet><sheetData><row r="1"><c r="A1B2"><v>x</v></c></row></sheetData></worksheet>';
    await expect(parseXlsx(makeXlsx(baseParts(badRef)))).rejects.toMatchObject({
      code: 'MALFORMED_INPUT',
    });
  });

  it('handles Excel 1900 leap bug, serial 60/60.5, pre-1900, and escaped custom formats', async () => {
    const sheet =
      '<worksheet><sheetData>' +
      '<row r="1">' +
      '<c r="A1" t="inlineStr"><is><t>d59</t></is></c>' +
      '<c r="B1" t="inlineStr"><is><t>d60</t></is></c>' +
      '<c r="C1" t="inlineStr"><is><t>d60half</t></is></c>' +
      '<c r="D1" t="inlineStr"><is><t>d61</t></is></c>' +
      '<c r="E1" t="inlineStr"><is><t>pre</t></is></c>' +
      '<c r="F1" t="inlineStr"><is><t>meters</t></is></c>' +
      '</row>' +
      '<row r="2">' +
      '<c r="A2" s="1"><v>59</v></c>' +
      '<c r="B2" s="1"><v>60</v></c>' +
      '<c r="C2" s="1"><v>60.5</v></c>' +
      '<c r="D2" s="1"><v>61</v></c>' +
      '<c r="E2" s="1"><v>0.5</v></c>' +
      '<c r="F2" s="2"><v>45658</v></c>' +
      '</row>' +
      '</sheetData></worksheet>';
    const styles =
      '<styleSheet><numFmts count="1"><numFmt numFmtId="164" formatCode="0.00\\m"/></numFmts>' +
      '<cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/></cellXfs></styleSheet>';
    const parsed = await parseXlsx(makeXlsx(baseParts(sheet, { 'xl/styles.xml': styles })));
    expect(parsed.rows[0]).toEqual({
      d59: '1900-02-28',
      d60: '1900-02-29',
      d60half: '1900-02-29',
      d61: '1900-03-01',
      pre: '0.5',
      meters: '45658',
    });
  });

  it('resolves relationship targets safely and skips inflating unrelated entries', async () => {
    // Leading /xl/ and ../xl/ targets should resolve cleanly.
    const wbRelsLeading =
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="../xl/worksheets/sheet1.xml"/>' +
      '</Relationships>';
    const sheet =
      '<worksheet><sheetData><row r="1"><c r="A1"><v>h</v></c></row><row r="2"><c r="A2"><v>1</v></c></row></sheetData></worksheet>';
    const parts = baseParts(sheet, { 'xl/_rels/workbook.xml.rels': wbRelsLeading });
    // Add an unrelated entry with invalid/corrupt raw deflate bytes by mutating a valid zip.
    const okZip = makeXlsx({
      ...parts,
      'xl/media/unused.bin': 'unrelated-content',
    });
    const parsed = await parseXlsx(okZip);
    expect(parsed.rows[0]).toEqual({ h: '1' });

    // Escaping path must be rejected.
    const wbRelsEscape =
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="../../evil.xml"/>' +
      '</Relationships>';
    await expect(
      parseXlsx(makeXlsx(baseParts(sheet, { 'xl/_rels/workbook.xml.rels': wbRelsEscape }))),
    ).rejects.toMatchObject({ code: 'MALFORMED_INPUT' });
  });

  it('handles lying small central-directory uncompressed size without silent truncation', async () => {
    const valid = buildXlsx(['col'], [['hello-world-value']]);
    // Patch the central-directory uncompressedBytes of xl/worksheets/sheet1.xml to 5 bytes.
    const mutated = new Uint8Array(valid);
    const view = new DataView(mutated.buffer, mutated.byteOffset, mutated.byteLength);
    const eocd = mutated.length - 22;
    const cdOffset = view.getUint32(eocd + 16, true);
    const entryCount = view.getUint16(eocd + 10, true);
    let cursor = cdOffset;
    const decoder = new TextDecoder();
    for (let i = 0; i < entryCount; i++) {
      const nameLen = view.getUint16(cursor + 28, true);
      const extraLen = view.getUint16(cursor + 30, true);
      const commentLen = view.getUint16(cursor + 32, true);
      const name = decoder.decode(mutated.subarray(cursor + 46, cursor + 46 + nameLen));
      if (name === 'xl/worksheets/sheet1.xml') {
        view.setUint32(cursor + 24, 5, true);
      }
      cursor += 46 + nameLen + extraLen + commentLen;
    }
    const parsed = await parseXlsx(mutated);
    expect(parsed.rows[0]?.col).toBe('hello-world-value');
  });

  it('rejects lying central-directory sizes when actual inflation exceeds maxUncompressedBytes or maxRatio', async () => {
    // 1) Lying small uncompressed size (5 bytes) while actual XML is > 2 KB.
    const bigSheet = buildXlsx(
      ['a'],
      Array.from({ length: 80 }, (_, i) => [`value-${i}-${'x'.repeat(20)}`]),
    );
    const mutatedSmall = new Uint8Array(bigSheet);
    const view1 = new DataView(
      mutatedSmall.buffer,
      mutatedSmall.byteOffset,
      mutatedSmall.byteLength,
    );
    const eocd1 = mutatedSmall.length - 22;
    let cursor1 = view1.getUint32(eocd1 + 16, true);
    const count1 = view1.getUint16(eocd1 + 10, true);
    const dec = new TextDecoder();
    for (let i = 0; i < count1; i++) {
      const nl = view1.getUint16(cursor1 + 28, true);
      const el = view1.getUint16(cursor1 + 30, true);
      const cl = view1.getUint16(cursor1 + 32, true);
      const name = dec.decode(mutatedSmall.subarray(cursor1 + 46, cursor1 + 46 + nl));
      if (name === 'xl/worksheets/sheet1.xml') {
        view1.setUint32(cursor1 + 24, 5, true);
      }
      cursor1 += 46 + nl + el + cl;
    }
    await expect(
      parseXlsx(mutatedSmall, { limits: { maxUncompressedBytes: 1500 } }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });

    // 2) Lying ratio: 200 KB of repetitive XML compresses to < 1 KB (ratio > 200:1),
    // but patched central directory claims uncompressedBytes = compressedBytes (1:1).
    const bombSheet = makeXlsx(
      baseParts(
        `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${'a'.repeat(200_000)}</t></is></c></row></sheetData></worksheet>`,
      ),
    );
    const mutatedBomb = new Uint8Array(bombSheet);
    const view2 = new DataView(mutatedBomb.buffer, mutatedBomb.byteOffset, mutatedBomb.byteLength);
    const eocd2 = mutatedBomb.length - 22;
    let cursor2 = view2.getUint32(eocd2 + 16, true);
    const count2 = view2.getUint16(eocd2 + 10, true);
    for (let i = 0; i < count2; i++) {
      const nl = view2.getUint16(cursor2 + 28, true);
      const el = view2.getUint16(cursor2 + 30, true);
      const cl = view2.getUint16(cursor2 + 32, true);
      const name = dec.decode(mutatedBomb.subarray(cursor2 + 46, cursor2 + 46 + nl));
      if (name === 'xl/worksheets/sheet1.xml') {
        const comp = view2.getUint32(cursor2 + 20, true);
        view2.setUint32(cursor2 + 24, comp, true);
      }
      cursor2 += 46 + nl + el + cl;
    }
    await expect(parseXlsx(mutatedBomb)).rejects.toMatchObject({ code: 'ARCHIVE_BOMB' });
  });

  it('skips corrupt or huge unrelated archive entries during selective extraction', async () => {
    const base = makeXlsx(
      baseParts(
        '<worksheet><sheetData><row r="1"><c r="A1"><v>h</v></c></row><row r="2"><c r="A2"><v>42</v></c></row></sheetData></worksheet>',
        {
          'xl/worksheets/sheet2.xml':
            '<worksheet><sheetData><row r="1"><c r="A1"><v>99</v></c></row></sheetData></worksheet>',
          'xl/media/large.bin': 'z'.repeat(100_000),
        },
      ),
    );
    // Corrupt the compressed stream of xl/worksheets/sheet2.xml (last byte before central dir or first byte of its payload).
    const mutated = new Uint8Array(base);
    const view = new DataView(mutated.buffer, mutated.byteOffset, mutated.byteLength);
    const eocd = mutated.length - 22;
    let cursor = view.getUint32(eocd + 16, true);
    const count = view.getUint16(eocd + 10, true);
    const dec = new TextDecoder();
    for (let i = 0; i < count; i++) {
      const nl = view.getUint16(cursor + 28, true);
      const el = view.getUint16(cursor + 30, true);
      const cl = view.getUint16(cursor + 32, true);
      const name = dec.decode(mutated.subarray(cursor + 46, cursor + 46 + nl));
      if (name === 'xl/worksheets/sheet2.xml') {
        const localOffset = view.getUint32(cursor + 42, true);
        const lnl = view.getUint16(localOffset + 26, true);
        const lel = view.getUint16(localOffset + 28, true);
        const payloadStart = localOffset + 30 + lnl + lel;
        mutated[payloadStart] = (mutated[payloadStart] ?? 0) ^ 0xff;
      }
      cursor += 46 + nl + el + cl;
    }
    // Selecting sheet 0 never inflates sheet2.xml or xl/media/large.bin, so maxUncompressedBytes: 4000 succeeds.
    const parsed = await parseXlsx(mutated, { limits: { maxUncompressedBytes: 4000 } });
    expect(parsed.rows).toEqual([{ h: '42' }]);
  });

  it('enforces shared-string and per-cell text budgets on parse and build', async () => {
    const shared = '<sst><si><t>h</t></si><si><t>abc</t></si><si><t>defg</t></si></sst>';
    const sheet =
      '<worksheet><sheetData>' +
      '<row r="1"><c r="A1" t="s"><v>0</v></c></row>' +
      '<row r="2"><c r="A2" t="s"><v>1</v></c></row>' +
      '<row r="3"><c r="A3" t="s"><v>2</v></c></row>' +
      '</sheetData></worksheet>';
    const bytes = makeXlsx(baseParts(sheet, { 'xl/sharedStrings.xml': shared }));

    // Exact limits pass: 3 shared strings, 1+3+4=8 total chars, max 4 chars per string.
    const ok = await parseXlsx(bytes, {
      limits: { maxSharedStrings: 3, maxSharedStringChars: 8, maxCellChars: 4 },
    });
    expect(ok.rows).toEqual([{ h: 'abc' }, { h: 'defg' }]);

    await expect(parseXlsx(bytes, { limits: { maxSharedStrings: 2 } })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    });
    await expect(parseXlsx(bytes, { limits: { maxSharedStringChars: 7 } })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    });
    await expect(parseXlsx(bytes, { limits: { maxCellChars: 3 } })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    });

    // Inline string maxCellChars
    await expect(
      parseXlsx(buildXlsx(['a'], [['12345']]), { limits: { maxCellChars: 4 } }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });

    // buildXlsx maxCellChars (including formula neutralisation prefix `'`)
    expect(() => buildXlsx(['a'], [['1234']], { limits: { maxCellChars: 4 } })).not.toThrow();
    expect(() => buildXlsx(['a'], [['12345']], { limits: { maxCellChars: 4 } })).toThrow(
      ToolkitError,
    );
    expect(() => buildXlsx(['a'], [['=123']], { limits: { maxCellChars: 4 } })).toThrow(
      /LIMIT|exceeds/,
    );
  });

  it('enforces exact boundaries on maxRows, maxColumns, maxOutputCells, maxOutputBytes and pre-zip XML', async () => {
    // buildXlsx exact boundaries
    const exactBuild = buildXlsx(
      ['a', 'b'],
      [
        ['1', '2'],
        ['3', '4'],
      ],
      { limits: { maxRows: 2, maxColumns: 2, maxOutputCells: 6 } },
    );
    expect(exactBuild.byteLength).toBeGreaterThan(0);

    expect(() =>
      buildXlsx(
        ['a', 'b'],
        [
          ['1', '2'],
          ['3', '4'],
          ['5', '6'],
        ],
        { limits: { maxRows: 2 } },
      ),
    ).toThrow(/LIMIT|row limit/);
    expect(() =>
      buildXlsx(['a', 'b', 'c'], [['1', '2', '3']], { limits: { maxColumns: 2 } }),
    ).toThrow(/LIMIT|column limit/);
    expect(() =>
      buildXlsx(
        ['a', 'b'],
        [
          ['1', '2'],
          ['3', '4'],
        ],
        { limits: { maxOutputCells: 5 } },
      ),
    ).toThrow(/LIMIT|cell limit/);
    expect(() =>
      buildXlsx(
        ['a', 'b'],
        [
          ['1', '2'],
          ['3', '4'],
        ],
        {
          limits: { maxOutputBytes: exactBuild.byteLength },
        },
      ),
    ).not.toThrow();
    expect(() =>
      buildXlsx(
        ['a', 'b'],
        [
          ['1', '2'],
          ['3', '4'],
        ],
        {
          limits: { maxOutputBytes: exactBuild.byteLength - 1 },
        },
      ),
    ).toThrow(/LIMIT|output limit/);

    // Compressible huge strings must be rejected pre-zip via maxUncompressedBytes / ratio bound
    expect(() =>
      buildXlsx(
        ['a'],
        Array.from({ length: 50 }, () => ['x'.repeat(2_000)]),
        { limits: { maxOutputBytes: 200, maxCellChars: 5_000 } },
      ),
    ).toThrow(/LIMIT|exceeds/);

    // parseXlsx exact maxRows boundary
    const twoRows = buildXlsx(['a'], [['1'], ['2']]);
    expect((await parseXlsx(twoRows, { limits: { maxRows: 2 } })).rows).toHaveLength(2);
    await expect(parseXlsx(twoRows, { limits: { maxRows: 1 } })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    });
  });

  it('handles wide data rows, sparse column gaps, and Unicode sheet names cleanly', async () => {
    const wb =
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheets><sheet name="بيانات &amp; تقارير" sheetId="1" r:id="rId1"/></sheets></workbook>';
    const wbRels =
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet1.xml"/>' +
      '</Relationships>';
    const sheet =
      '<worksheet><sheetData>' +
      '<row r="1"><c r="A1" t="inlineStr"><is><t>first</t></is></c><c r="XFD1" t="inlineStr"><is><t>last</t></is></c></row>' +
      '<row r="2"><c r="A2"><v>1</v></c><c r="Z2"><v>ignored</v></c><c r="XFD2"><v>2</v></c></row>' +
      '</sheetData></worksheet>';
    const parsed = await parseXlsx(
      makeXlsx(baseParts(sheet, { 'xl/workbook.xml': wb, 'xl/_rels/workbook.xml.rels': wbRels })),
      { sheet: 'بيانات & تقارير' },
    );
    expect(parsed.sheetNames).toEqual(['بيانات & تقارير']);
    expect(parsed.columns).toEqual(['first', 'last']);
    expect(parsed.rows).toEqual([{ first: '1', last: '2' }]);
  });

  it('rejects malformed XML, invalid relationships, bad inputs and junk limits with ToolkitError', async () => {
    // External target on sheet relationship
    const extRels =
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="https://evil.example/s.xml" TargetMode="External"/>' +
      '</Relationships>';
    const okSheet =
      '<worksheet><sheetData><row r="1"><c r="A1"><v>a</v></c></row></sheetData></worksheet>';
    await expect(
      parseXlsx(makeXlsx(baseParts(okSheet, { 'xl/_rels/workbook.xml.rels': extRels }))),
    ).rejects.toMatchObject({ code: 'MALFORMED_INPUT' });

    // Unclosed <row> and missing <sheetData>
    await expect(
      parseXlsx(makeXlsx(baseParts('<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c>'))),
    ).rejects.toMatchObject({ code: 'MALFORMED_INPUT' });
    await expect(
      parseXlsx(makeXlsx(baseParts('<worksheet><other/></worksheet>'))),
    ).rejects.toMatchObject({
      code: 'MALFORMED_INPUT',
    });

    // Out-of-range column ref (XFE1) & non-integer shared string index
    await expect(
      parseXlsx(
        makeXlsx(
          baseParts(
            '<worksheet><sheetData><row r="1"><c r="XFE1"><v>1</v></c></row></sheetData></worksheet>',
          ),
        ),
      ),
    ).rejects.toMatchObject({ code: 'MALFORMED_INPUT' });
    await expect(
      parseXlsx(
        makeXlsx(
          baseParts(
            '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0abc</v></c></row></sheetData></worksheet>',
            {
              'xl/sharedStrings.xml': '<sst><si><t>x</t></si></sst>',
            },
          ),
        ),
      ),
    ).rejects.toMatchObject({ code: 'MALFORMED_INPUT' });

    // Invalid sheet selector & invalid buildXlsx runtime inputs
    const simple = buildXlsx(['a'], [['1']]);
    await expect(parseXlsx(simple, { sheet: -1 })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(parseXlsx(simple, { sheet: 1.5 })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(() => buildXlsx(['a'], [[Number.NaN]])).toThrow(ToolkitError);
    expect(() => buildXlsx(['a'], [[null as unknown as string]])).toThrow(ToolkitError);
    expect(() => buildXlsx(['a'], 'not-array' as unknown as string[][])).toThrow(ToolkitError);

    // Fail-closed validation on all new limits
    for (const key of [
      'maxCellChars',
      'maxSharedStrings',
      'maxSharedStringChars',
      'maxUncompressedBytes',
    ] as const) {
      await expect(parseXlsx(simple, { limits: { [key]: 0 } })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
      await expect(parseXlsx(simple, { limits: { [key]: 1.5 } })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
    }

    // AbortSignal
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(parseXlsx(simple, { signal: ctrl.signal })).rejects.toMatchObject({
      code: 'ABORTED',
    });
    expect(() => buildXlsx(['a'], [['1']], { signal: ctrl.signal })).toThrow(ToolkitError);
  });

  it('streams wide rows incrementally without string-length RangeError and enforces data-row column and XFD ceilings', async () => {
    // Wide row with large escaped cells fails quickly with typed LIMIT_EXCEEDED, never raw RangeError
    for (const count of [200, 1200]) {
      let caught: unknown;
      try {
        buildXlsx(['a'], [Array(count).fill('&'.repeat(100_000))], {
          limits: { maxUncompressedBytes: 1000, maxColumns: 2000 },
        });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ToolkitError);
      expect((caught as ToolkitError).code).toBe('LIMIT_EXCEEDED');
    }

    // Data row exceeding limits.maxColumns is rejected
    let rowLimitErr: unknown;
    try {
      buildXlsx(['a'], [Array(50).fill('x')], { limits: { maxColumns: 5 } });
    } catch (err) {
      rowLimitErr = err;
    }
    expect(rowLimitErr).toBeInstanceOf(ToolkitError);
    expect((rowLimitErr as ToolkitError).code).toBe('LIMIT_EXCEEDED');

    // Header or data row exceeding Excel's 16,384-column (XFD) ceiling is rejected
    expect(() =>
      buildXlsx(Array(16_385).fill('a'), [], { limits: { maxColumns: 20_000 } }),
    ).toThrow(ToolkitError);
    expect(() =>
      buildXlsx(['a'], [Array(16_385).fill('x')], { limits: { maxColumns: 20_000 } }),
    ).toThrow(ToolkitError);

    // Exact 16,384-column boundary is valid and round-trips through parseXlsx
    const maxCols = Array.from({ length: 16_384 }, (_, i) => `c${i}`);
    const maxRow = Array.from({ length: 16_384 }, (_, i) => (i === 16_383 ? 'xfd' : 'v'));
    const maxBytes = buildXlsx(maxCols, [maxRow], { limits: { maxColumns: 16_384 } });
    const parsedMax = await parseXlsx(maxBytes, { limits: { maxColumns: 16_384 } });
    expect(parsedMax.columns).toHaveLength(16_384);
    expect(parsedMax.columns[16_383]).toBe('c16383');
    expect(parsedMax.rows[0]?.c16383).toBe('xfd');
  });

  it('reports configured maxCellChars on multi-run rich text overflow and rejects omitted r past XFD', async () => {
    const richOverflow = makeXlsx(
      baseParts(
        '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><r><t>12345678</t></r><r><t>901</t></r></is></c></row></sheetData></worksheet>',
      ),
    );
    await expect(parseXlsx(richOverflow, { limits: { maxCellChars: 10 } })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
      message: 'Cell text exceeds the limit of 10 characters.',
      details: { maxCellChars: 10 },
    });

    const omittedPastXfd = makeXlsx(
      baseParts(
        '<worksheet><sheetData><row r="1"><c r="XFD1" t="inlineStr"><is><t>a</t></is></c><c t="inlineStr"><is><t>b</t></is></c></row></sheetData></worksheet>',
      ),
    );
    await expect(parseXlsx(omittedPastXfd)).rejects.toMatchObject({
      code: 'MALFORMED_INPUT',
    });
  });
});
