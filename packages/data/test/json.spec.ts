import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ToolkitError } from '@leviro/toolkit-core';
import ts from 'typescript';
import { afterAll, describe, expect, it } from 'vitest';
import * as jsonModule from '../src/json.js';
import { formatJson, jsonToTypeScript, validateJson } from '../src/json.js';

describe('formatJson — format/minify', () => {
  it('pretty-prints with 2-space indent by default', () => {
    // JSON.parse(input) then JSON.stringify(parsed, null, 2)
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

  it('accepts a bare scalar document (JSON.parse allows it)', () => {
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

  it('strips a leading BOM (otherwise it folds into the parse)', () => {
    expect(formatJson('\uFEFF{"a":1}', { minify: true })).toBe('{"a":1}');
  });

  it('rejects non-string input', () => {
    expect(() => formatJson(42 as unknown as string)).toThrow(/must be a string/);
  });

  it('rejects a bad indent and hostile indent/limits objects with INVALID_INPUT', () => {
    expect(() => formatJson('{}', { indent: 11 })).toThrow(/indent/);
    expect(() => formatJson('{}', { indent: 1.5 })).toThrow(/indent/);
    for (const bad of [
      Object.create(null),
      JSON.parse('{"toString":{},"valueOf":{}}'),
      {
        get toString(): never {
          throw new TypeError('hostile');
        },
      },
      Symbol('s'),
      1n,
    ]) {
      expect(() => formatJson('{}', { indent: bad as never })).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      );
      expect(() => formatJson('{}', { limits: { maxDepth: bad as never } })).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      );
    }
  });

  it('does not expose internal parseJsonForConvert helper on the json subpath', () => {
    expect('parseJsonForConvert' in jsonModule).toBe(false);
  });
});

describe('formatJson — limits', () => {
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

  it('rejects invalid limit values (including unsafe integers like 1e20)', () => {
    expect(() => formatJson('{}', { limits: { maxDepth: 0 } })).toThrow(/positive integer/);
    expect(() => formatJson('{}', { limits: { maxDepth: 1.5 } })).toThrow(/positive integer/);
    expect(() => formatJson('{}', { limits: { maxDepth: -3 } })).toThrow(/positive integer/);
    expect(() => formatJson('{}', { limits: { maxInputChars: 1e20 } })).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() =>
      formatJson('{}', { limits: { maxInputChars: Number.MAX_SAFE_INTEGER + 2 } }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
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

describe('jsonToTypeScript — interface generation', () => {
  it('generates interfaces for a nested object with arrays', () => {
    // users array → singular("users")="user" → pascal → User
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
    expect(out).not.toContain('export interface B');
  });

  it('deduplicates identical object shapes across different keys', () => {
    const out = jsonToTypeScript('{"first":{"a":1},"second":{"a":1}}');
    expect(out).toBe(
      'export interface First {\n  a: number;\n}\n\nexport interface Root {\n  first: First;\n  second: First;\n}',
    );
    expect(out.match(/export interface\b/g)).toHaveLength(2);
    assertStrictTypeScriptCompiles(out, 'cross-key-dedup');

    const nested = jsonToTypeScript('{"nested":{"a":{"x":1}},"again":{"x":1}}');
    expect(nested).toContain('export interface A {\n  x: number;\n}');
    expect(nested).not.toContain('export interface Again');
    expect(nested).toContain('again: A;');
    assertStrictTypeScriptCompiles(nested, 'cross-level-dedup');

    const reordered = jsonToTypeScript('{"first":{"a":1,"b":"s"},"second":{"b":"t","a":2}}');
    expect(reordered.match(/export interface\b/g)).toHaveLength(2);
    expect(reordered).toContain('first: First;\n  second: First;');
    assertStrictTypeScriptCompiles(reordered, 'cross-key-reordered-dedup');

    const shape = { a1: 1, a2: 2, a3: 3, a4: 4, a5: 5, a6: 6, a7: 7, a8: 8 };
    const exactSample = JSON.stringify({ first: shape, second: { ...shape, a1: 99 } });
    const exactOut = jsonToTypeScript(exactSample);
    expect(exactOut.match(/export interface\b/g)).toHaveLength(2);
    expect(jsonToTypeScript(exactSample, { limits: { maxOutputChars: exactOut.length } })).toBe(
      exactOut,
    );
    expect(() =>
      jsonToTypeScript(exactSample, { limits: { maxOutputChars: exactOut.length - 1 } }),
    ).toThrow(expect.objectContaining({ code: 'LIMIT_EXCEEDED' }));
    assertStrictTypeScriptCompiles(exactOut, 'cross-key-exact-budget');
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

  it('caps the scalar-root output and enforces maxInputChars on rootName', () => {
    // The per-declaration charge cannot see a caller-supplied rootName; the
    // final output check must catch a giant `export type` alias, and huge
    // rootName strings must fail maxInputChars before processing.
    expect(() =>
      jsonToTypeScript('1', {
        rootName: 'x'.repeat(1000),
        limits: { maxOutputChars: 100 },
      }),
    ).toThrow(expect.objectContaining({ code: 'LIMIT_EXCEEDED' }));
    expect(() =>
      jsonToTypeScript('1', {
        rootName: ' '.repeat(1_000_000),
        limits: { maxInputChars: 10 },
      }),
    ).toThrow(expect.objectContaining({ code: 'LIMIT_EXCEEDED' }));
  });

  it('charges property lines incrementally for a single wide object', () => {
    const wide = JSON.stringify(
      Object.fromEntries(Array.from({ length: 1_000 }, (_, i) => [`prop_${i}`, i])),
    );
    let caught: { code?: string; details?: Record<string, unknown> } | undefined;
    try {
      jsonToTypeScript(wide, { limits: { maxOutputChars: 200 } });
    } catch (err) {
      caught = err as { code?: string; details?: Record<string, unknown> };
    }
    expect(caught?.code).toBe('LIMIT_EXCEEDED');
    expect(caught?.details?.outputChars).toBeGreaterThan(200);
    expect(caught?.details?.outputChars).toBeLessThan(300);
  });

  it('aborts incrementally on amplifying nested-array unions before allocating huge strings', () => {
    const deepNested: unknown[] = [];
    for (let i = 0; i < 60; i++) {
      let node: unknown = i % 3 === 0 ? i : i % 3 === 1 ? 's' : true;
      for (let d = 0; d < i; d++) node = [node];
      deepNested.push(node);
    }
    let caught: { code?: string; details?: Record<string, unknown> } | undefined;
    try {
      jsonToTypeScript(JSON.stringify(deepNested), { limits: { maxOutputChars: 100 } });
    } catch (err) {
      caught = err as { code?: string; details?: Record<string, unknown> };
    }
    expect(caught?.code).toBe('LIMIT_EXCEEDED');
    expect(caught?.details?.outputChars).toBeGreaterThan(100);
    expect(caught?.details?.outputChars).toBeLessThan(200);
  });

  it('deduplicates repeated root-named child interfaces without false LIMIT_EXCEEDED at exact budget', () => {
    const shape = { a1: 1, a2: 2, a3: 3, a4: 4, a5: 5, a6: 6, a7: 7, a8: 8 };
    const sample = JSON.stringify({
      a: { root: shape },
      b: { root: { ...shape, a1: 99 } },
    });
    const out = jsonToTypeScript(sample);
    expect(out.match(/export interface Root2\b/g)).toHaveLength(1);
    expect(jsonToTypeScript(sample, { limits: { maxOutputChars: out.length } })).toBe(out);
    expect(() => jsonToTypeScript(sample, { limits: { maxOutputChars: out.length - 1 } })).toThrow(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
    assertStrictTypeScriptCompiles(out, 'dedup-root-child');
  });
});

interface QueuedTsSource {
  label: string;
  source: string;
}

const generatedTypeScript: QueuedTsSource[] = [];

function assertStrictTypeScriptCompiles(source: string, label = 'case'): void {
  generatedTypeScript.push({ label, source });
}

function assertUniqueDeclarationNames(source: string): string[] {
  const names = [...source.matchAll(/^export (?:interface|type) ([A-Za-z_$][A-Za-z0-9_$]*)/gm)].map(
    (m) => m[1] as string,
  );
  expect(new Set(names).size, `duplicate TS declarations in:\n${source}`).toBe(names.length);
  return names;
}

afterAll(() => {
  if (generatedTypeScript.length === 0) return;
  const dir = mkdtempSync(join(tmpdir(), 'toolkit-data-ts-'));
  try {
    const options: ts.CompilerOptions = {
      strict: true,
      noEmit: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      skipLibCheck: true,
    };
    const files = generatedTypeScript.map((entry, index) => {
      const slug = entry.label.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 40) || 'case';
      const file = join(dir, `generated-${index}-${slug}.ts`);
      writeFileSync(file, entry.source, 'utf8');
      return file;
    });
    const program = ts.createProgram(files, options);
    const diagnostics = ts.getPreEmitDiagnostics(program);
    const formatted = diagnostics.map((d) => {
      const message = ts.flattenDiagnosticMessageText(d.messageText, '\n');
      if (d.file && typeof d.start === 'number') {
        const { line, character } = d.file.getLineAndCharacterOfPosition(d.start);
        return `${d.file.fileName}:${line + 1}:${character + 1} ${message}\n${d.file.text}`;
      }
      return message;
    });
    expect(
      formatted,
      `TypeScript diagnostics for ${generatedTypeScript.length} declarations`,
    ).toEqual([]);
  } finally {
    generatedTypeScript.length = 0;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('jsonToTypeScript — root arrays, heterogeneous shapes, collisions', () => {
  it('preserves root array structure and all heterogeneous element fields', () => {
    const out = jsonToTypeScript('[{"a":1},{"b":2}]');
    expect(out).toMatch(/export type Root\s*=/);
    expect(out).not.toMatch(/export interface Root\b/);
    expect(out).toContain('a: number;');
    expect(out).toContain('b: number;');
    assertStrictTypeScriptCompiles(out);
  });

  it('handles homogeneous root arrays without duplicate interfaces', () => {
    const out = jsonToTypeScript('[{"id":1,"name":"a"},{"name":"b","id":2}]');
    expect(out).toMatch(/export type Root\s*=\s*RootItem\[\];/);
    expect(out.match(/export interface RootItem\b/g)).toHaveLength(1);
    assertStrictTypeScriptCompiles(out);
  });

  it('handles empty root array, primitive/null combinations, and nested arrays', () => {
    for (const sample of [
      '[]',
      '[null,1]',
      '[null,{"a":1}]',
      '[[1,2],["x"],[]]',
      '[{"a":[null,1]},{"b":[[true],[]]}]',
    ]) {
      const out = jsonToTypeScript(sample);
      expect(out).toMatch(/export type Root\s*=/);
      assertStrictTypeScriptCompiles(out);
    }
  });

  it('disambiguates different shapes resolving to the same PascalCase name', () => {
    const out = jsonToTypeScript('{"A B":{"x":1},"A-B":{"y":2}}');
    expect(out).toContain('x: number;');
    expect(out).toContain('y: number;');
    expect(out.match(/export interface AB\b/g)).toHaveLength(1);
    expect(out.match(/export interface AB2\b/g)).toHaveLength(1);
    assertStrictTypeScriptCompiles(out);
  });

  it('deduplicates genuinely identical shapes resolving to the same PascalCase name regardless of key order', () => {
    const out = jsonToTypeScript('{"A B":{"x":1,"y":"s"},"A-B":{"y":"t","x":2}}');
    expect(out.match(/export interface AB\b/g)).toHaveLength(1);
    expect(out).not.toContain('AB2');
    assertStrictTypeScriptCompiles(out);
  });

  it('avoids self-referential/duplicate declarations on recursive-looking nested names', () => {
    const out = jsonToTypeScript('{"node":{"node":{"v":1}}}');
    expect(out).toContain('v: number;');
    expect(out.match(/export interface Node\b/g)).toHaveLength(1);
    expect(out.match(/export interface Node2\b/g)).toHaveLength(1);
    assertStrictTypeScriptCompiles(out);
  });

  it('protects rootName from collisions with nested keys', () => {
    const objOut = jsonToTypeScript('{"root":{"x":1}}');
    expect(objOut.match(/export interface Root\b/g)).toHaveLength(1);
    expect(objOut.match(/export interface Root2\b/g)).toHaveLength(1);
    assertStrictTypeScriptCompiles(objOut);

    const arrOut = jsonToTypeScript('[{"root":{"x":1}}]');
    expect(arrOut).toMatch(/export type Root\s*=/);
    expect(arrOut).not.toMatch(/export interface Root\b/);
    assertStrictTypeScriptCompiles(arrOut);
  });

  it('charges output budget across root array type declarations too', () => {
    const sample = JSON.stringify(Array.from({ length: 20 }, (_, i) => ({ [`k${i}`]: i })));
    expect(() => jsonToTypeScript(sample, { limits: { maxOutputChars: 120 } })).toThrow(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
  });
});

describe('jsonToTypeScript — valid TypeScript identifiers and property keys', () => {
  it('sanitizes numeric-leading, punctuation, Unicode, and empty/Pascal-empty type names with unique declarations', () => {
    const samples: Array<{
      label: string;
      json: string;
      expectedNames: string[];
      snippets: string[];
    }> = [
      {
        label: 'numeric-only',
        json: '{"123":{"v":1}}',
        expectedNames: ['T123', 'Root'],
        snippets: ['"123": T123;'],
      },
      {
        label: 'numeric-prefixed',
        json: '{"123abc":{"v":1},"123-def":{"w":2}}',
        expectedNames: ['T123abc', 'T123Def', 'Root'],
        snippets: ['v: number;', 'w: number;'],
      },
      {
        label: 'punctuation-collision',
        json: '{"---":{"a":1},"...":{"b":2},"🔥":{"c":3}}',
        expectedNames: ['Item', 'Item2', 'Item3', 'Root'],
        snippets: ['a: number;', 'b: number;', 'c: number;'],
      },
      {
        label: 'unicode-collision',
        json: '{"مرحبا":{"a":1},"日本語":{"b":2}}',
        expectedNames: ['Item', 'Item2', 'Root'],
        snippets: ['a: number;', 'b: number;'],
      },
      {
        label: 'empty-key',
        json: '{"":{"a":1}}',
        expectedNames: ['Item', 'Root'],
        snippets: ['"": Item;'],
      },
    ];
    for (const sample of samples) {
      const out = jsonToTypeScript(sample.json);
      const names = assertUniqueDeclarationNames(out);
      expect(names).toEqual(sample.expectedNames);
      for (const snippet of sample.snippets) {
        expect(out).toContain(snippet);
      }
      assertStrictTypeScriptCompiles(out, sample.label);
    }
  });

  it('sanitizes custom rootName values and rejects non-string rootName', () => {
    for (const rootName of ['123', '---', '🔥', 'class', 'string', '']) {
      const out = jsonToTypeScript('{"a":1}', { rootName });
      assertStrictTypeScriptCompiles(out);
    }
    expect(() => jsonToTypeScript('{}', { rootName: 42 as unknown as string })).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });

  it('handles reserved-word keys and escaped property keys (quotes, backslashes, controls, newlines)', () => {
    const obj = {
      class: 1,
      constructor: { v: 2 },
      'a"b\\c\nd\re\tf\u0000\u001f\u2028\u2029': 'ok',
    };
    const out = jsonToTypeScript(JSON.stringify(obj));
    assertStrictTypeScriptCompiles(out);
  });

  it('handles deeply repeated colliding names deterministically', () => {
    const sample = '{"item":{"x":1},"item2":{"y":2},"items":[{"z":3},{"w":4}]}';
    const out = jsonToTypeScript(sample);
    assertStrictTypeScriptCompiles(out);
    expect(out).toContain('x: number;');
    expect(out).toContain('y: number;');
    expect(out).toContain('z: number;');
    expect(out).toContain('w: number;');
  });
});
