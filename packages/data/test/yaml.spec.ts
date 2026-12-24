import { ToolkitError } from '@leviro/toolkit-core';
import { describe, expect, it } from 'vitest';
import { dumpYaml, parseYaml } from '../src/yaml.js';

/**
 * Parity corpus: every expectation below is the js-yaml 4.3.0-defaults
 * output (verified byte-identical against js-yaml 5.6.1 with the parity
 * schema — see docs/DEPENDENCY-AUDIT.md).
 */
describe('parseYaml — js-yaml 4.x resolution parity', () => {
  it('resolves timestamps to Date objects', () => {
    const value = parseYaml('d: 2026-12-23') as { d: Date };
    expect(value.d).toBeInstanceOf(Date);
    expect(value.d.toISOString()).toBe('2026-12-23T00:00:00.000Z');
    const dt = parseYaml('d: 2026-12-23T10:00:00Z') as { d: Date };
    expect(dt.d.toISOString()).toBe('2026-12-23T10:00:00.000Z');
  });

  it('resolves YAML 1.1 booleans the 4.x way: true/false only, yes/no/on are strings', () => {
    expect(parseYaml('a: true\nb: false')).toEqual({ a: true, b: false });
    expect(parseYaml('a: yes\nb: no\nc: on\nd: off')).toEqual({
      a: 'yes',
      b: 'no',
      c: 'on',
      d: 'off',
    });
  });

  it('resolves numbers including hex and floats', () => {
    expect(parseYaml('a: 42\nb: 3.14\nc: -7\nd: 0x1f')).toEqual({ a: 42, b: 3.14, c: -7, d: 31 });
  });

  it('resolves nulls', () => {
    expect(parseYaml('a: null\nb:\nc: ~')).toEqual({ a: null, b: null, c: null });
  });

  it('applies << merge keys', () => {
    expect(parseYaml('base: &b\n  x: 1\nd:\n  <<: *b\n  y: 2')).toEqual({
      base: { x: 1 },
      d: { x: 1, y: 2 },
    });
  });

  it('parses flow collections', () => {
    expect(parseYaml('arr: [1, "two", three]')).toEqual({ arr: [1, 'two', 'three'] });
    expect(parseYaml('map: {a: 1, b: [2]}')).toEqual({ map: { a: 1, b: [2] } });
  });

  it('parses block literals and folded scalars', () => {
    expect(parseYaml('multi: |\n  line1\n  line2')).toEqual({ multi: 'line1\nline2\n' });
    expect(parseYaml('folded: >\n  a\n  b')).toEqual({ folded: 'a b\n' });
  });

  it('decodes !!binary', () => {
    const value = parseYaml('bin: !!binary aGVsbG8=') as { bin: Uint8Array };
    expect(Buffer.from(value.bin).toString()).toBe('hello');
  });

  it('handles anchors and aliases (shared references)', () => {
    const value = parseYaml('a: &x\n  k: v\nb: *x') as { a: { k: string }; b: { k: string } };
    expect(value.a).toEqual({ k: 'v' });
    expect(value.b).toEqual({ k: 'v' });
    expect(value.a).toBe(value.b); // same reference, as js-yaml produces
  });

  it('duplicate keys: rejected (js-yaml 4+/5 default)', () => {
    // js-yaml 4.3.0 made duplicated mapping keys an error;
    // 5.6.1 keeps that behaviour.
    try {
      parseYaml('a: 1\na: 2');
      expect.unreachable();
    } catch (error) {
      expect((error as ToolkitError).code).toBe('MALFORMED_INPUT');
      expect((error as ToolkitError).message).toMatch(/duplicated mapping key/);
    }
  });

  it('handles Arabic keys and values, including Arabic-Indic digits as strings', () => {
    expect(parseYaml('عربي: نعم\nرقم: ١٢٣')).toEqual({ عربي: 'نعم', رقم: '١٢٣' });
  });

  it('strips a leading BOM', () => {
    expect(parseYaml('\uFEFFa: 1')).toEqual({ a: 1 });
  });

  it('parses bare scalars; rejects empty documents (js-yaml 4+/5 parity)', () => {
    expect(parseYaml('hello')).toBe('hello');
    expect(() => parseYaml('')).toThrow(/Invalid YAML/);
    expect(() => parseYaml('# only a comment')).toThrow(/Invalid YAML/);
  });

  it('throws MALFORMED_INPUT with line info on invalid YAML', () => {
    try {
      parseYaml('a: 1\n  b: [unclosed');
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ToolkitError);
      const err = error as ToolkitError;
      expect(err.code).toBe('MALFORMED_INPUT');
      expect(err.message).toMatch(/Invalid YAML/);
      expect(err.details?.line).toBeTypeOf('number');
    }
  });

  it('rejects !!js tags (safe schema)', () => {
    expect(() => parseYaml('a: !!js/function "function(){return 1}"')).toThrow();
  });
});

describe('parseYaml — alias/billion-laughs defense', () => {
  // Each level doubles the previous: a 24-level bomb is ~2 KB of input that
  // expands to 2^25 nodes — far past the default 5M node budget.
  const bomb = (levels: number) => {
    let doc = 'a: &x ["seed"]\n';
    for (let i = 0; i < levels; i++) {
      const ref = i === 0 ? 'x' : `y${i - 1}`;
      doc += `b${i}: &y${i} [ *${ref}, *${ref} ]${i < levels - 1 ? '\n' : ''}`;
    }
    return doc;
  };

  it('counts alias EXPANSIONS, not distinct objects', () => {
    try {
      parseYaml(bomb(24));
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ToolkitError);
      expect((error as ToolkitError).code).toBe('LIMIT_EXCEEDED');
      expect((error as ToolkitError).message).toMatch(/nodes/);
    }
  });

  it('passes a modest DAG through', () => {
    const value = parseYaml(bomb(10));
    expect(value).toBeTruthy();
  });

  it('honours a caller-raised node budget', () => {
    expect(() => parseYaml('a: &x [1,2]\nb: [*x,*x]', { limits: { maxNodes: 3 } })).toThrow(
      /nodes/,
    );
  });

  it('enforces the depth budget on nested structures', () => {
    // Re-indent the whole body each level, or the mapping keys collide.
    // js-yaml 5 caps nesting natively at 100, so stay under it to exercise
    // OUR budget rather than the parser's.
    let doc = 'a: 1';
    for (let i = 0; i < 90; i++) {
      doc = `a:\n${doc
        .split('\n')
        .map((line) => `  ${line}`)
        .join('\n')}`;
    }
    expect(() => parseYaml(doc, { limits: { maxDepth: 50 } })).toThrow(/deeper/);
    expect(() => parseYaml(doc, { limits: { maxDepth: 100 } })).not.toThrow();
    // Past js-yaml's native cap the parser error surfaces instead.
    let deep = 'a: 1';
    for (let i = 0; i < 150; i++) {
      deep = `a:\n${deep
        .split('\n')
        .map((line) => `  ${line}`)
        .join('\n')}`;
    }
    expect(() => parseYaml(deep)).toThrow(/nesting exceeded/);
  });

  it('enforces the input budget', () => {
    expect(() => parseYaml(`a: ${'x'.repeat(500)}`, { limits: { maxInputChars: 100 } })).toThrow(
      /exceeds/,
    );
  });
});

describe('dumpYaml', () => {
  it('round-trips a parsed document', () => {
    const doc = 'users:\n  - id: 1\n    name: Ali\n';
    expect(parseYaml(dumpYaml(parseYaml(doc)))).toEqual(parseYaml(doc));
  });

  it('dumps Dates as YAML timestamps', () => {
    expect(dumpYaml({ d: new Date('2026-12-23T00:00:00Z') })).toContain('2026-12-23');
  });

  it('quotes ambiguous strings so they do not re-resolve as booleans/numbers', () => {
    const out = dumpYaml({ a: 'yes', b: '42', c: 'null' });
    expect(parseYaml(out)).toEqual({ a: 'yes', b: '42', c: 'null' });
  });

  it('honours indent 1-10 and rejects indent:0 or non-integer/hostile indent', () => {
    expect(dumpYaml({ a: { b: 1 } }, { indent: 1 })).toBe('a:\n b: 1\n');
    expect(dumpYaml({ a: { b: 1 } }, { indent: 4 })).toBe('a:\n    b: 1\n');
    expect(() => dumpYaml({ a: { b: 1 } }, { indent: 0 })).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => dumpYaml({}, { indent: 99 })).toThrow(/indent/);
    for (const bad of [
      Object.create(null),
      JSON.parse('{"toString":{},"valueOf":{}}'),
      {
        get toString(): never {
          throw new TypeError('hostile');
        },
      },
    ]) {
      expect(() => dumpYaml({}, { indent: bad as never })).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      );
    }
  });

  it('wraps throwing getters on dumped values as typed ToolkitError', () => {
    const hostile: Record<string, unknown> = {};
    Object.defineProperty(hostile, 'a', {
      enumerable: true,
      get() {
        throw Object.create(null);
      },
    });
    expect(() => dumpYaml(hostile)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
  });

  it('handles Arabic without escaping', () => {
    expect(dumpYaml({ name: 'أحمد' })).toContain('أحمد');
  });

  it('counts alias expansions before dumping (dump explodes shared DAGs)', () => {
    const shared = { x: [1, 2] };
    const value = { a: shared, b: shared, c: shared };
    expect(dumpYaml(value)).toContain('x:');
    expect(() => dumpYaml(value, { limits: { maxNodes: 5 } })).toThrow(/nodes/);
  });

  it('enforces the output budget', () => {
    expect(() => dumpYaml({ a: 'x'.repeat(500) }, { limits: { maxOutputChars: 100 } })).toThrow(
      /output/,
    );
  });
});
