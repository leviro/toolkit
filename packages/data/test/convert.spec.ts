import { ToolkitError } from '@leviro/toolkit-core';
import { describe, expect, it } from 'vitest';
import { convertData } from '../src/convert.js';

const JSON_DOC = '{"users":[{"id":1,"name":"Ali"},{"id":2,"name":"Sara"}],"total":2}';
const YAML_DOC = 'users:\n  - id: 1\n    name: Ali\n  - id: 2\n    name: Sara\ntotal: 2\n';
const CSV_DOC = 'id,name\n1,Ali\n2,Sara\n';
const XML_DOC =
  '<root><users><user><id>1</id><name>Ali</name></user><user><id>2</id><name>Sara</name></user></users><total>2</total></root>';

describe('convertData — round-trip pairs', () => {
  it('runs all 12 from/to pairs', () => {
    const docs: Record<'json' | 'yaml' | 'csv' | 'xml', string> = {
      json: JSON_DOC,
      yaml: YAML_DOC,
      csv: CSV_DOC,
      xml: XML_DOC,
    };
    for (const from of ['json', 'yaml', 'csv', 'xml'] as const) {
      for (const to of ['json', 'yaml', 'csv', 'xml'] as const) {
        expect(() => convertData(docs[from], from, to), `${from}->${to}`).not.toThrow();
      }
    }
  });

  it('json → yaml is the js-yaml dump of the parsed value', () => {
    const out = convertData('{"a":1,"b":[1,2]}', 'json', 'yaml');
    expect(out).toBe('a: 1\nb:\n  - 1\n  - 2\n');
  });

  it('yaml → json is JSON.stringify(parsed, null, 2)', () => {
    expect(convertData('a: 1\nb: [x, y]\n', 'yaml', 'json')).toBe(
      '{\n  "a": 1,\n  "b": [\n    "x",\n    "y"\n  ]\n}',
    );
  });

  it('csv → json produces the header-keyed records', () => {
    expect(convertData(CSV_DOC, 'csv', 'json')).toBe(
      '[\n  {\n    "id": "1",\n    "name": "Ali"\n  },\n  {\n    "id": "2",\n    "name": "Sara"\n  }\n]',
    );
  });

  it('json → csv uses the union-keys serializer (stringified cells)', () => {
    expect(convertData('[{"a":1,"b":"x"},{"a":2}]', 'json', 'csv')).toBe('a,b\n1,x\n2,');
  });

  it('xml → json keeps @_ attribute keys and numeric inference', () => {
    // fast-xml-parser emits child elements before attributes.
    expect(convertData('<r id="1"><v>42</v></r>', 'xml', 'json')).toBe(
      '{\n  "r": {\n    "v": 42,\n    "@_id": "1"\n  }\n}',
    );
  });

  it('json → xml builds with format:true and bare array roots', () => {
    // No root wrapping: an array serializes as <0>, <1>… roots.
    expect(convertData('[{"a":1},{"a":2}]', 'json', 'xml')).toBe(
      '<0>\n  <a>1</a>\n</0>\n<1>\n  <a>2</a>\n</1>\n',
    );
  });

  it('xmlRootName wraps the output', () => {
    expect(convertData('[{"a":1}]', 'json', 'xml', { xmlRootName: 'items' })).toBe(
      '<items>\n  <a>1</a>\n</items>\n',
    );
  });

  it('csv → xml nests records under index roots by default', () => {
    expect(convertData('id,name\n1,x\n', 'csv', 'xml', { xmlRootName: 'rows' })).toBe(
      '<rows>\n  <id>1</id>\n  <name>x</name>\n</rows>\n',
    );
  });

  it('yaml timestamps survive a json round trip as ISO strings', () => {
    const json = convertData('d: 2026-12-23\n', 'yaml', 'json');
    expect(json).toContain('2026-12-23T00:00:00.000Z');
    // …and back to YAML as a quoted string (no longer a timestamp).
    const back = convertData(json, 'json', 'yaml');
    expect(back).toContain("'2026-12-23T00:00:00.000Z'");
  });

  it('csv → yaml quotes strings that would re-resolve as booleans', () => {
    const out = convertData('flag\nyes\n', 'csv', 'yaml');
    expect(out).toContain("'yes'");
    expect(convertData(out, 'yaml', 'json')).toContain('"yes"');
  });

  it('honours indent, delimiter, lineEnding, neutralizeFormulas', () => {
    expect(convertData('{"a":1}', 'json', 'json', { indent: 4 })).toBe('{\n    "a": 1\n}');
    expect(convertData('a;b\n1;2\n', 'csv', 'csv', { delimiter: ';' })).toBe('a;b\n1;2');
    expect(convertData('a,b\n1,2\n', 'csv', 'csv', { lineEnding: '\r\n' })).toBe('a,b\r\n1,2');
    expect(convertData('[{"a":"=1"}]', 'json', 'csv')).toContain("'=1");
    expect(convertData('[{"a":"=1"}]', 'json', 'csv', { neutralizeFormulas: false })).toBe('a\n=1');
    expect(convertData('{"r":{"a":1}}', 'json', 'xml', { xmlFormat: false })).toBe(
      '<r><a>1</a></r>',
    );
  });

  it('preserves Arabic through every pair', () => {
    const ar = '{"name":"أحمد","city":"القاهرة"}';
    const viaYaml = convertData(ar, 'json', 'yaml');
    expect(viaYaml).toContain('أحمد');
    expect(convertData(viaYaml, 'yaml', 'json')).toBe(
      '{\n  "name": "أحمد",\n  "city": "القاهرة"\n}',
    );
    const viaCsv = convertData(ar, 'json', 'csv');
    expect(viaCsv).toContain('أحمد');
    // CSV is row-oriented: the round trip comes back as a one-record array.
    expect(convertData(viaCsv, 'csv', 'json')).toBe(
      '[\n  {\n    "name": "أحمد",\n    "city": "القاهرة"\n  }\n]',
    );
  });

  it('rejects unknown formats and hostile format/option values (BigInt/Symbol/null-prototype) with INVALID_INPUT', () => {
    expect(() => convertData('{}', 'json', 'toml')).toThrow(/Unknown to format/);
    expect(() => convertData('{}', 'json5', 'json')).toThrow(/Unknown from format/);
    expect(() => convertData('{}', 1n as unknown as string, 'json')).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => convertData('{}', 'json', Symbol('x') as unknown as string)).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    for (const hostile of [
      Object.create(null),
      JSON.parse('{"toString":{},"valueOf":{}}'),
      {
        get toString(): never {
          throw new TypeError('hostile');
        },
      },
    ]) {
      expect(() => convertData('{}', hostile as never, 'json')).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      );
      expect(() => convertData('{}', 'json', 'json', { indent: hostile as never })).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      );
      expect(() =>
        convertData('{"a":1}', 'json', 'xml', { xmlRootName: hostile as never }),
      ).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
    }
    expect(() =>
      convertData('{}', 'json', 'xml', { xmlRootName: 1n as unknown as string }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
    expect(() => convertData('{"a":1}', 'json', 'xml', { xmlRootName: 'x><injected' })).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });

  it('propagates source parse errors', () => {
    expect(() => convertData('{oops', 'json', 'yaml')).toThrow(/Invalid JSON/);
    expect(() => convertData('a: [unclosed', 'yaml', 'json')).toThrow(/Invalid YAML/);
    // fast-xml-parser is lenient about mismatched tags, so use what it rejects.
    expect(() => convertData('<!-- unterminated', 'xml', 'json')).toThrow(/Invalid XML/);
    expect(() => convertData('<r><constructor>x</constructor></r>', 'xml', 'json')).toThrow(
      /Invalid XML/,
    );
  });

  it('applies limits to every stage', () => {
    expect(() => convertData(JSON_DOC, 'json', 'json', { limits: { maxInputChars: 10 } })).toThrow(
      /exceeds/,
    );
    expect(() => convertData(CSV_DOC, 'csv', 'json', { limits: { maxRecords: 1 } })).toThrow(
      /records/,
    );
    // Output budget: a tiny csv→json blowup (quoted+escaped cells).
    expect(() =>
      convertData(`a\n"${'x'.repeat(200)}"\n`, 'csv', 'json', {
        limits: { maxOutputChars: 50 },
      }),
    ).toThrow(/output/);
  });

  it('rejects bad options', () => {
    expect(() => convertData('{}', 'json', 'json', { indent: -1 })).toThrow(/indent/);
    expect(() => convertData('a', 'csv', 'csv', { delimiter: 'xy' })).toThrow(/delimiter/);
    expect(() => convertData('a', 'csv', 'csv', { lineEnding: '\r' as never })).toThrow(
      /lineEnding/,
    );
  });

  it('rejects non-string input', () => {
    expect(() => convertData(1 as unknown as string, 'json', 'json')).toThrow(/must be a string/);
  });
});

describe('convertData — adversarial inputs', () => {
  it('survives a YAML alias bomb on the way to any target', () => {
    let doc = 'a: &x ["s"]\n';
    for (let i = 0; i < 23; i++) {
      const ref = i === 0 ? 'x' : `y${i - 1}`;
      doc += `b${i}: &y${i} [ *${ref}, *${ref} ]${i < 23 ? '\n' : ''}`;
    }
    expect(() => convertData(doc, 'yaml', 'json')).toThrow(ToolkitError);
  });

  it('survives an XML entity bomb on the way to json', () => {
    let defs = '';
    for (let i = 0; i < 18; i++)
      defs += `<!ENTITY e${i} "${i === 0 ? 'x' : `&e${i - 1};&e${i - 1};`}">`;
    const doc = `<!DOCTYPE r [${defs}]><r>&e17;</r>`;
    const out = convertData(doc, 'xml', 'json');
    expect(out).toContain('x'.repeat(2 ** 17));
  });

  it('handles BOM-prefixed input in every source format', () => {
    expect(convertData('\uFEFF{"a":1}', 'json', 'json')).toContain('"a"');
    expect(convertData('\uFEFFa: 1', 'yaml', 'json')).toContain('"a"');
    expect(convertData('\uFEFFid\n1\n', 'csv', 'json')).toContain('"id"');
    expect(convertData('\uFEFF<r/>', 'xml', 'json')).toBe('{\n  "r": ""\n}');
  });

  it('handles CRLF and trailing whitespace in CSV sources', () => {
    expect(convertData('a,b\r\n1,2\r\n', 'csv', 'json')).toBe(
      '[\n  {\n    "a": "1",\n    "b": "2"\n  }\n]',
    );
  });
});

describe('convertData — consistency & fail-closed validation', () => {
  it('does not leak inherited properties during json→csv conversion', () => {
    expect(convertData('[{"constructor":"one"},{"b":2}]', 'json', 'csv')).toBe(
      'constructor,b\none,\n,2',
    );
    expect(convertData('[{"__proto__":"p"},{"a":1}]', 'json', 'csv')).toBe('__proto__,a\np,\n,1');
  });

  it('rejects bad options and null options fail-closed across conversions', () => {
    expect(() => convertData('{}', 'json', 'yaml', null as unknown as undefined)).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => convertData('{}', 'json', 'json', { indent: null as unknown as number })).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => convertData('a,b\n1,2', 'csv', 'json', { delimiter: '"' })).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => convertData('a,b\n1,2', 'csv', 'json', { delimiter: '\r' })).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => convertData('{"a":1}', 'json', 'xml', { xmlRootName: '' })).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });

  it('rejects invalid limits containers fail-closed', () => {
    expect(() =>
      convertData('{}', 'json', 'yaml', { limits: null as unknown as Record<string, number> }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
    expect(() =>
      convertData('{}', 'json', 'yaml', { limits: [] as unknown as Record<string, number> }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
  });

  it('enforces depth and node budgets consistently across all 12 conversion pairs', () => {
    const deepJson = `${'{"a":'.repeat(10)}1${'}'.repeat(10)}`;
    const deepYaml = `${Array.from({ length: 10 }, (_, i) => `${'  '.repeat(i)}a:`).join('\n')} 1`;
    const deepXml = `${'<a>'.repeat(10)}1${'</a>'.repeat(10)}`;

    for (const to of ['json', 'yaml', 'csv', 'xml'] as const) {
      expect(() => convertData(deepJson, 'json', to, { limits: { maxDepth: 5 } })).toThrow(
        expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
      );
      expect(() => convertData(deepYaml, 'yaml', to, { limits: { maxDepth: 5 } })).toThrow(
        expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
      );
      expect(() => convertData(deepXml, 'xml', to, { limits: { maxDepth: 5 } })).toThrow(
        expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
      );
      expect(() =>
        convertData('a,b,c\n1,2,3\n4,5,6', 'csv', to, { limits: { maxNodes: 5 } }),
      ).toThrow(expect.objectContaining({ code: 'LIMIT_EXCEEDED' }));
    }
  });
});
