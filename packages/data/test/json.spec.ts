import { ToolkitError } from '@leviro/toolkit-core';
import { describe, expect, it } from 'vitest';
import { formatJson, jsonToTypeScript, validateJson } from '../src/json.js';

describe('formatJson — Toolbay JsonFormatter parity', () => {
  it('pretty-prints with 2-space indent by default', () => {
    // Toolbay: JSON.parse(input) then JSON.stringify(parsed, null, 2)
    expect(formatJson('{"a":1,"b":[1,2]}')).toBe('{\n  "a": 1,\n  "b": [\n    1,\n    2\n  ]\n}');
  });

  it('minifies', () => {
    expect(formatJson('{ "a" : 1 ,  "b" : 2 }', { minify: true })).toBe('{"a":1,"b":2}');
  });

  it('honours a custom indent', () => {
    expect(formatJson('{"a":1}', { indent: 4 })).toBe('{\n    "a": 1\n}');
    expect(formatJson('{"a":1}', { indent: 0 })).toBe('{"a":1}');
  });

  it('normalises key order to insertion order and drops nothing', () => {
    expect(formatJson('{"b":1,"a":2}', { minify: true })).toBe('{"b":1,"a":2}');
  });

  it('preserves scalars, nesting, unicode, and escaped characters', () => {
    const input = '{"s":"مرحبا","n":1.5,"t":true,"nul":null,"e":"a\\"b\\\\c\\nd","arr":[{},[]]}';
    expect(JSON.parse(formatJson(input))).toEqual(JSON.parse(input));
  });

  it('accepts a bare scalar document like Toolbay (JSON.parse allows it)', () => {
    expect(formatJson('42')).toBe('42');
    expect(formatJson('"hi"')).toBe('"hi"');
    expect(formatJson('null')).toBe('null');
  });

  it('throws MALFORMED_INPUT on invalid JSON', () => {
    try {
      formatJson('{\n  "a": oops\n}');
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ToolkitError);
      const err = error as ToolkitError;
      expect(err.code).toBe('MALFORMED_INPUT');
      expect(err.message).toMatch(/Invalid JSON/);
      // Node 24's V8 no longer appends "(line X column Y)" or "at position N";
      // the extractor keeps working where V8 provides them, so details stay
      // optional here.
      expect(typeof err.message).toBe('string');
    }
  });

  it('strips a leading BOM (toolkit fix — Toolbay folded it into the parse)', () => {
    expect(formatJson('\uFEFF{"a":1}', { minify: true })).toBe('{"a":1}');
  });

  it('rejects non-string input', () => {
    expect(() => formatJson(42 as unknown as string)).toThrow(/must be a string/);
  });

  it('rejects a bad indent', () => {
    expect(() => formatJson('{}', { indent: 11 })).toThrow(/indent/);
    expect(() => formatJson('{}', { indent: 1.5 })).toThrow(/indent/);
  });
});

describe('formatJson — limits Toolbay never had', () => {
  it('enforces the input budget', () => {
    expect(() => formatJson(`"${'x'.repeat(200)}"`, { limits: { maxInputChars: 100 } })).toThrow(
      /exceeds the limit/,
    );
  });

  it('enforces the depth budget', () => {
    const deep = `${'['.repeat(300)}${']'.repeat(300)}`;
    expect(() => formatJson(deep, { limits: { maxDepth: 256 } })).toThrow(/deeper/);
    expect(() => formatJson(deep, { limits: { maxDepth: 400 } })).not.toThrow();
  });

  it('rejects invalid limit values', () => {
    expect(() => formatJson('{}', { limits: { maxDepth: 0 } })).toThrow(/positive integer/);
    expect(() => formatJson('{}', { limits: { maxDepth: 1.5 } })).toThrow(/positive integer/);
    expect(() => formatJson('{}', { limits: { maxDepth: -3 } })).toThrow(/positive integer/);
  });
});

describe('validateJson', () => {
  it('returns the parsed value for valid JSON', () => {
    const result = validateJson('{"a":[1,2]}');
    expect(result.valid).toBe(true);
    if (result.valid) expect(result.value).toEqual({ a: [1, 2] });
  });

  it('returns invalid with a message for malformed JSON, never throws', () => {
    const result = validateJson('{"a":}');
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.error).toBeTruthy();
  });

  it('reports invalid without throwing for structural problems', () => {
    const result = validateJson('{\n  "a": oops\n}');
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.error).toMatch(/JSON/);
  });

  it('treats over-depth as structurally invalid, not a thrown guard rail', () => {
    const deep = `${'['.repeat(300)}]${']'.repeat(300)}`;
    const result = validateJson(deep, { limits: { maxDepth: 256 } });
    expect(result.valid).toBe(false);
  });

  it('still enforces the input budget as a thrown guard rail', () => {
    expect(() => validateJson(`"${'x'.repeat(200)}"`, { limits: { maxInputChars: 10 } })).toThrow(
      ToolkitError,
    );
  });
});

describe('jsonToTypeScript — Toolbay JsonToTypescript parity', () => {
  it('generates interfaces for a nested object with arrays', () => {
    // Toolbay: users array → singular("users")="user" → pascal → User
    const out = jsonToTypeScript('{"users":[{"id":1,"name":"x"}],"count":3,"ok":true}');
    expect(out).toContain('export interface User {\n  id: number;\n  name: string;\n}');
    expect(out).toContain(
      'export interface Root {\n  users: User[];\n  count: number;\n  ok: boolean;\n}',
    );
    // Root interface emitted last.
    expect(out.indexOf('export interface User')).toBeLessThan(out.indexOf('export interface Root'));
  });

  it('maps null members to optional and empty arrays to unknown[]', () => {
    const out = jsonToTypeScript('{"a":null,"b":[]}');
    expect(out).toContain('a?: null;');
    expect(out).toContain('b: unknown[];');
  });

  it('unions heterogeneous array items', () => {
    const out = jsonToTypeScript('{"items":[1,"a"]}');
    expect(out).toContain('items: (number | string)[];');
  });

  it('deduplicates identical interface shapes', () => {
    const out = jsonToTypeScript('{"a":{"x":1},"b":{"x":2}}');
    expect(out.match(/export interface A/g)).toHaveLength(1);
  });

  it('quotes non-identifier keys', () => {
    const out = jsonToTypeScript('{"user-data":[{"full-name":"x"}]}');
    expect(out).toContain('"user-data"');
    expect(out).toContain('"full-name": string;');
  });

  it('pascal-cases on non-alphanumeric boundaries', () => {
    const out = jsonToTypeScript('{"order_items":[{"line_item":{"sub":1}}]}');
    // Root key → OrderItem[] (singularised array item name); nested line_item
    // object → LineItem interface.
    expect(out).toContain('order_items: OrderItem[];');
    expect(out).toContain('export interface OrderItem');
    expect(out).toContain('export interface LineItem');
  });

  it('emits a type alias for scalar/array roots', () => {
    expect(jsonToTypeScript('42')).toBe('export type Root = number;');
    expect(jsonToTypeScript('[1,2,3]')).toBe('export type Root = number[];');
    expect(jsonToTypeScript('"str"')).toBe('export type Root = string;');
  });

  it('honours rootName', () => {
    expect(jsonToTypeScript('{"a":1}', { rootName: 'payload' })).toContain(
      'export interface Payload',
    );
  });

  it('throws MALFORMED_INPUT on invalid JSON', () => {
    expect(() => jsonToTypeScript('{oops')).toThrow(/Invalid JSON/);
  });

  it('enforces the depth budget', () => {
    let deep = '1';
    for (let i = 0; i < 300; i++) deep = `{"a":${deep}}`;
    expect(() => jsonToTypeScript(deep, { limits: { maxDepth: 256 } })).toThrow(/deeper/);
  });

  it('enforces maxOutputChars while generating interfaces', () => {
    // 30 distinct keys → 30 child interfaces + the root: generation must
    // stop with a typed LIMIT_EXCEEDED instead of allocating the whole
    // generated file and checking after the fact.
    const sample = JSON.stringify(
      Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, { x: i }])),
    );
    try {
      jsonToTypeScript(sample, { limits: { maxOutputChars: 100 } });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ToolkitError);
      expect((error as ToolkitError).code).toBe('LIMIT_EXCEEDED');
    }
    // The same sample passes with a realistic budget.
    expect(jsonToTypeScript(sample)).toContain('export interface');
  });

  it('caps the scalar-root output (unbounded rootName)', () => {
    // The per-declaration charge cannot see a caller-supplied rootName; the
    // final output check must catch a giant `export type` alias.
    expect(() =>
      jsonToTypeScript('1', {
        rootName: 'x'.repeat(1000),
        limits: { maxOutputChars: 100 },
      }),
    ).toThrow(expect.objectContaining({ code: 'LIMIT_EXCEEDED' }));
  });
});
