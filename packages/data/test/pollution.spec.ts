import { describe, expect, it } from 'vitest';
import { convertData } from '../src/convert.js';
import { parseCsv, serializeCsv } from '../src/csv.js';
import { jsonToTypeScript } from '../src/json.js';
import { parseXml } from '../src/xml.js';
import { parseYaml } from '../src/yaml.js';

/**
 * Prototype-pollution adversarial suite. Every pipeline that builds objects
 * from untrusted keys must produce own properties (or reject), never mutate
 * Object.prototype. `__proto__`, `constructor`, and `prototype` are the three
 * classic vectors.
 */
describe('prototype pollution through every pipeline', () => {
  it('JSON.parse path: __proto__ stays an own property', () => {
    const value = parseYaml('clean: 1') as Record<string, unknown>; // sanity: Object.prototype untouched below
    expect(value).toBeTruthy();
    const parsed = JSON.parse('{"__proto__":{"polluted":true},"a":1}') as Record<string, unknown>;
    expect(Object.hasOwn(parsed, '__proto__')).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype);
  });

  it('YAML: __proto__ key does not pollute', () => {
    const doc = '__proto__:\n  polluted: true\na: 1\n';
    const value = parseYaml(doc) as Record<string, unknown>;
    // Whatever shape js-yaml produces, Object.prototype must be untouched.
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf({})).toBe(Object.prototype);
    // The key must be reachable as data on the parsed document.
    // biome-ignore lint/suspicious/noProto: pollution probe — the accessor is the vector under test
    const own = Object.getOwnPropertyDescriptor(value, '__proto__')?.value ?? value['__proto__'];
    expect(own).toEqual({ polluted: true });
  });

  it('CSV: __proto__ header becomes an own property of each record', () => {
    const rows = parseCsv('__proto__,a\npolluted,1\nx,2');
    const row0 = rows[0];
    if (!row0) throw new Error('expected at least one record');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.hasOwn(row0, '__proto__')).toBe(true);
    // biome-ignore lint/suspicious/noProto: pollution probe — own-property read of the poisoned key
    expect(row0['__proto__']).toBe('polluted');
    expect(rows).toHaveLength(2);
  });

  it('CSV serializer: __proto__ key serializes as a normal column', () => {
    const row = JSON.parse('{"__proto__":"p","a":1}') as Record<string, unknown>;
    expect(serializeCsv([row])).toBe('__proto__,a\np,1');
    expect(({} as Record<string, unknown>).p).toBeUndefined();
  });

  it('XML: __proto__ element is rejected outright (fxp native defense)', () => {
    // fast-xml-parser 5 refuses reserved JS names as element names, so the
    // vector dies at parse time with MALFORMED_INPUT instead of polluting.
    expect(() => parseXml('<r><__proto__>p</__proto__><a>1</a></r>')).toThrow(/reserved/);
    expect(({} as Record<string, unknown>).p).toBeUndefined();
    // As an attribute it is plain data under the @_ prefix.
    const value = parseXml('<r __proto__="p"><a>1</a></r>') as { r: Record<string, unknown> };
    expect(value.r['@___proto__']).toBe('p');
    expect(({} as Record<string, unknown>).p).toBeUndefined();
  });

  it('XML attributes: @_@_proto__ style keys stay data', () => {
    const value = parseXml('<r __proto__="p"/>') as { r: Record<string, unknown> };
    expect(({} as Record<string, unknown>).p).toBeUndefined();
    expect(value.r['@___proto__']).toBe('p');
  });

  it('jsonToTypeScript: __proto__ key emits an unquoted identifier member (it is one), no pollution', () => {
    const out = jsonToTypeScript('{"__proto__":{"x":1},"a":2}');
    expect(out).toContain('__proto__: Proto;');
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });

  it('convertData json→yaml→json round-trips __proto__ as data', () => {
    const out = convertData('{"__proto__":{"p":1},"a":1}', 'json', 'yaml');
    expect(out).toContain('__proto__');
    const back = JSON.parse(convertData(out, 'yaml', 'json')) as Record<string, unknown>;
    expect(({} as Record<string, unknown>).p).toBeUndefined();
    expect(Object.hasOwn(back, '__proto__')).toBe(true);
  });

  it('convertData csv→json with a __proto__ column does not pollute', () => {
    const out = convertData('__proto__,a\np,1\n', 'csv', 'json');
    expect(({} as Record<string, unknown>).p).toBeUndefined();
    expect(out).toContain('"__proto__": "p"');
  });

  it('constructor.prototype vector: YAML', () => {
    parseYaml('constructor:\n  prototype:\n    polluted: true\n');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('constructor.prototype vector: XML is rejected at parse time', () => {
    // fxp refuses `constructor` as an element name — the vector cannot exist.
    expect(() =>
      parseXml('<r><constructor><prototype><polluted>1</polluted></prototype></constructor></r>'),
    ).toThrow(/reserved/);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('Object.prototype survives every pipeline with exactly its original keys', () => {
    const before = Object.keys(Object.prototype).sort().join(',');
    parseYaml('__proto__: {a: 1}');
    parseCsv('__proto__,x\ny,1');
    parseXml('<r __proto__="v"/>');
    JSON.parse('{"__proto__":{"z":2}}');
    const after = Object.keys(Object.prototype).sort().join(',');
    expect(after).toBe(before);
  });
});
