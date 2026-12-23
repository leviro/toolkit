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
    // 45658 = 2025-01-01 (post-1900 path); time discarded, Toolbay parity.
    expect(parsed.rows[0]).toEqual({ builtin: '2025-01-01', custom: '2025-01-01', plain: '45658' });
  });

  it('keeps Toolbay header semantics: first position wins, last mapping wins', async () => {
    const sheet =
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
      '<row r="1"><c r="A1" t="inlineStr"><is><t>dup</t></is></c><c r="B1" t="inlineStr"><is><t>other</t></is></c><c r="C1" t="inlineStr"><is><t>dup</t></is></c></row>' +
      '<row r="2"><c r="A2" t="inlineStr"><is><t>a</t></is></c><c r="B2" t="inlineStr"><is><t>b</t></is></c><c r="C2" t="inlineStr"><is><t>c</t></is></c></row>' +
      '</sheetData></worksheet>';
    const parsed = await parseXlsx(makeXlsx(baseParts(sheet)));
    expect(parsed.columns).toEqual(['dup', 'other']);
    // The LAST column named "dup" (C) wins the mapping — Toolbay's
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
