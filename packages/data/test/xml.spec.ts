import { ToolkitError } from '@leviro/toolkit-core';
import { describe, expect, it } from 'vitest';
import { parseXml, serializeXml } from '../src/xml.js';

describe('parseXml — parse', () => {
  it('parses elements, attributes (@_ prefix), and text', () => {
    expect(parseXml('<r id="7">text</r>')).toEqual({ r: { '@_id': '7', '#text': 'text' } });
  });

  it('repeated elements become arrays', () => {
    expect(parseXml('<r><i>x</i><i>y</i></r>')).toEqual({ r: { i: ['x', 'y'] } });
  });

  it('infers numeric tag values (parser default)', () => {
    // fast-xml-parser's strnum-based inference: integers, floats, negatives,
    // exponent notation, and leading-zero strings all become numbers.
    expect(parseXml('<r><a>42</a><b>3.5</b><c>abc</c><d>007</d><e>-2</e><f>1e3</f></r>')).toEqual({
      r: { a: 42, b: 3.5, c: 'abc', d: 7, e: -2, f: 1000 },
    });
  });

  it('nests deeply', () => {
    expect(parseXml('<a><b><c><d>1</d></c></b></a>')).toEqual({ a: { b: { c: { d: 1 } } } });
  });

  it('handles CDATA', () => {
    expect(parseXml('<r><![CDATA[raw <text> & stuff]]></r>')).toEqual({ r: 'raw <text> & stuff' });
  });

  it('handles an XML declaration (kept as a ?xml node, )', () => {
    expect(parseXml('<?xml version="1.0"?><r a="1"/>')).toEqual({
      '?xml': { '@_version': '1.0' },
      r: { '@_a': '1' },
    });
  });

  it('strips a leading BOM', () => {
    expect(parseXml('\uFEFF<r/>')).toEqual({ r: '' });
  });

  it('handles Arabic tags content and attributes', () => {
    expect(parseXml('<جذر اسم="أحمد"><عنصر>قيمة</عنصر></جذر>')).toEqual({
      جذر: { '@_اسم': 'أحمد', عنصر: 'قيمة' },
    });
  });

  it('throws MALFORMED_INPUT on XML the parser rejects', () => {
    // fast-xml-parser is lenient about mismatched tags, but
    // rejects unclosed comments and its own reserved-name rule.
    try {
      parseXml('<!-- unterminated');
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ToolkitError);
      expect((error as ToolkitError).code).toBe('MALFORMED_INPUT');
    }
    expect(() => parseXml('<r><constructor>x</constructor></r>')).toThrow(/reserved/);
  });

  it('rejects non-string input', () => {
    expect(() => parseXml(null as unknown as string)).toThrow(/must be a string/);
  });
});

describe('parseXml — bounded entity expansion (the billion-laughs defense)', () => {
  it('decodes the five built-in entities exactly as the native parser did', () => {
    expect(parseXml('<r>&amp;&lt;&gt;&quot;&apos;</r>')).toEqual({ r: '&<>"\'' });
  });

  it('decodes numeric references (decimal and hex)', () => {
    expect(parseXml('<r>&#65;&#x42;&#1575;</r>')).toEqual({ r: 'AB\u0627' });
  });

  it('expands custom DTD entities', () => {
    expect(parseXml('<!DOCTYPE r [<!ENTITY n "42">]><r>&n;</r>')).toEqual({ r: '42' });
  });

  it('expands chained entities multiplicatively', () => {
    const dtd = '<!DOCTYPE r [<!ENTITY a "ha"><!ENTITY b "&a;&a;"><!ENTITY c "&b;&b;">]>';
    // c → b,b → a,a,a,a → 4×"ha"
    expect(parseXml(`${dtd}<r>&c;</r>`)).toEqual({ r: 'hahahaha' });
  });

  it('expands entities inside attributes', () => {
    expect(parseXml('<!DOCTYPE r [<!ENTITY n "Ali">]><r a="&n;"/>')).toEqual({
      r: { '@_a': 'Ali' },
    });
  });

  it('rejects cyclic entities instead of hanging', () => {
    try {
      parseXml('<!DOCTYPE r [<!ENTITY a "&b;&b;"><!ENTITY b "&a;">]><r>&a;</r>');
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ToolkitError);
      expect((error as ToolkitError).code).toBe('MALFORMED_INPUT');
      expect((error as ToolkitError).message).toMatch(/[Cc]yclic/);
    }
  });

  it('stops self-referencing entities', () => {
    expect(() => parseXml('<!DOCTYPE r [<!ENTITY a "&a;&a;">]><r>&a;</r>')).toThrow(/Cyclic/);
  });

  it('enforces the expansion budget on a 2^19 laugh bomb', () => {
    // 20 doubling levels (e0..e19): e19 = 2^19 ≈ 524k chars of "x" from a
    // ~1.2 KB document.
    let defs = '';
    for (let i = 0; i < 20; i++) {
      defs += `<!ENTITY e${i} "${i === 0 ? 'x' : `&e${i - 1};&e${i - 1};`}">`;
    }
    const doc = `<!DOCTYPE r [${defs}]><r>&e19;</r>`;
    const value = parseXml(doc) as { r: string };
    expect(value.r).toHaveLength(2 ** 19);
    // A tighter budget rejects it.
    expect(() => parseXml(doc, { limits: { maxEntityExpansionChars: 100_000 } })).toThrow(
      /expansion/,
    );
  });

  it('enforces the entity definition cap', () => {
    let defs = '';
    for (let i = 0; i < 200; i++) defs += `<!ENTITY e${i} "x">`;
    expect(() =>
      parseXml(`<!DOCTYPE r [${defs}]><r/>`, { limits: { maxEntityDefinitions: 100 } }),
    ).toThrow(/entities/);
  });

  it('leaves Object.prototype-named references literal (own-property-safe lookup)', () => {
    // Regression: the builtin-entity map was a plain object, so
    // `&constructor;`/`&toString;` resolved to INHERITED functions — a
    // truthy non-string that crashed the expander with a raw TypeError
    // instead of staying literal. Map.get is own-property-safe.
    expect(parseXml('<r>&constructor;</r>')).toEqual({ r: '&constructor;' });
    expect(parseXml('<r>&toString;</r>')).toEqual({ r: '&toString;' });
    expect(parseXml('<r>&__proto__;</r>')).toEqual({ r: '&__proto__;' });
    // Built-ins still decode.
    expect(parseXml('<r>&amp;&lt;</r>')).toEqual({ r: '&<' });
  });

  it('entity-reference scanning is linear (quadratic regression)', () => {
    // 200k bare ampersands with no `;` anywhere: the old unbounded
    // indexOf(';', amp+1) rescanned the whole tail per reference —
    // O(n²) ≈ 2×10^10 character visits (tens of seconds). The bounded
    // 256-char scan is linear and finishes in milliseconds.
    const doc = `<r>${'&'.repeat(200_000)}</r>`;
    const t = performance.now();
    const value = parseXml(doc);
    const ms = performance.now() - t;
    expect(value).toEqual({ r: '&'.repeat(200_000) });
    expect(ms).toBeLessThan(5000);
  });

  it('enforces the node budget before expanding (toolkit addition)', () => {
    // { r: '&n;' } walks as root(1) + text cell(2): a 1-node budget must
    // throw a typed LIMIT_EXCEEDED before the expansion allocates.
    const doc = '<!DOCTYPE r [<!ENTITY n "x">]><r>&n;</r>';
    expect(() => parseXml(doc, { limits: { maxNodes: 1 } })).toThrow(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
    expect(() => parseXml(doc, { limits: { maxNodes: 2 } })).not.toThrow();
  });

  it('charges the node budget on entity-free documents too', () => {
    // REGRESSION (acceptance): the walk used to be skipped entirely when a
    // document declared no entities, so maxNodes never applied to plain
    // documents. The tree here is root(1) + r(1) + 100×(element + text)
    // = 202 nodes; the budget must bind with or without entities.
    const doc = `<r>${'<i>x</i>'.repeat(100)}</r>`;
    expect(() => parseXml(doc, { limits: { maxNodes: 50 } })).toThrow(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
    expect(() => parseXml(doc, { limits: { maxNodes: 100_000 } })).not.toThrow();
    // Entity documents behave exactly as before.
    const withEntities = '<!DOCTYPE r [<!ENTITY n "x">]><r>&n;</r>';
    expect(parseXml(withEntities, { limits: { maxNodes: 100_000 } })).toEqual({ r: 'x' });
  });

  it('reports expansion-budget failures as typed ToolkitErrors', () => {
    let defs = '';
    for (let i = 0; i < 20; i++) {
      defs += `<!ENTITY e${i} "${i === 0 ? 'x' : `&e${i - 1};&e${i - 1};`}">`;
    }
    const doc = `<!DOCTYPE r [${defs}]><r>&e19;</r>`;
    try {
      parseXml(doc, { limits: { maxEntityExpansionChars: 1000 } });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ToolkitError);
      expect((error as ToolkitError).code).toBe('LIMIT_EXCEEDED');
    }
  });

  it('leaves undefined entity references literal (native parser behaviour)', () => {
    expect(parseXml('<r>&nope;</r>')).toEqual({ r: '&nope;' });
  });

  it('leaves bare ampersands and semicolon-less references literal without swallowing later entities', () => {
    expect(parseXml('<r>a & b &amp c</r>')).toEqual({ r: 'a & b &amp c' });
    expect(parseXml('<r>a & b &amp; c</r>')).toEqual({ r: 'a & b & c' });
    expect(parseXml('<r>a &b &amp; c</r>')).toEqual({ r: 'a &b & c' });
    expect(parseXml('<r>a &b&amp; c</r>')).toEqual({ r: 'a &b& c' });
  });

  it('leaves malformed numeric character references literal instead of partial-parsing', () => {
    expect(parseXml('<r>&#65abc;&#x42xyz;&#;&#x;&#+65;</r>')).toEqual({
      r: '&#65abc;&#x42xyz;&#;&#x;&#+65;',
    });
  });

  it('handles closing brackets inside quoted DOCTYPE entity values', () => {
    expect(
      parseXml('<!DOCTYPE r [<!ENTITY a "hello ] world"><!ENTITY b "ok">]><r>&a; &b;</r>'),
    ).toEqual({ r: 'hello ] world ok' });
    expect(parseXml("<!DOCTYPE r [<!ENTITY a 'x]y'>]><r>&a;</r>")).toEqual({ r: 'x]y' });
  });

  it('handles a bare DOCTYPE without a subset', () => {
    expect(parseXml('<!DOCTYPE r><r a="1"/>')).toEqual({ r: { '@_a': '1' } });
  });

  it('DOCTYPE stripping is linear (CodeQL ReDoS regression)', () => {
    // 100k `<!DOCTYPE` prefixes with no `[`, `]` or `>` anywhere: the strip
    // scanner must visit each character once. Quadratic behaviour would take
    // minutes here; a MALFORMED_INPUT error downstream is an acceptable
    // outcome — the point is that the strip itself never hangs.
    const input = '<!DOCTYPE'.repeat(100_000);
    const t = performance.now();
    try {
      parseXml(input);
    } catch {
      // malformed-document error is fine
    }
    expect(performance.now() - t).toBeLessThan(2000);
    // And a DOCTYPE-heavy *well-formed* document still strips correctly.
    const many = '<!DOCTYPE r [<!ENTITY n "42">]>'.repeat(50);
    expect(() => parseXml(`${many}<r>&n;</r>`)).not.toThrow();
  });

  it('enforces the input budget', () => {
    expect(() => parseXml(`<r>${'x'.repeat(500)}</r>`, { limits: { maxInputChars: 100 } })).toThrow(
      /exceeds/,
    );
  });

  it('enforces the depth budget (fast-xml-parser natively caps at 101 levels)', () => {
    // 90 levels pass the native cap but exceed our 50-level budget.
    const doc = `${'<a>'.repeat(90)}d${'</a>'.repeat(90)}`;
    expect(() => parseXml(doc, { limits: { maxDepth: 50 } })).toThrow(/deeper/);
    expect(() => parseXml(doc, { limits: { maxDepth: 100 } })).not.toThrow();
    // Past the native cap the parser's own error surfaces as MALFORMED_INPUT.
    expect(() => parseXml(`${'<a>'.repeat(200)}d${'</a>'.repeat(200)}`)).toThrow(
      /Maximum nested tags/,
    );
  });
});

describe('serializeXml — build', () => {
  it('builds pretty-printed XML by default (format: true)', () => {
    expect(serializeXml({ r: { '@_id': '1', i: ['a', 'b'] } })).toBe(
      '<r id="1">\n  <i>a</i>\n  <i>b</i>\n</r>\n',
    );
  });

  it('builds compact XML with format: false', () => {
    expect(serializeXml({ r: { a: 1 } }, { format: false })).toBe('<r><a>1</a></r>');
  });

  it('wraps under rootName', () => {
    expect(serializeXml([{ a: 1 }], { rootName: 'items', format: false })).toBe(
      '<items><a>1</a></items>',
    );
  });

  it('honours a custom indent', () => {
    expect(serializeXml({ r: { a: 1 } }, { indent: '\t' })).toBe('<r>\n\t<a>1</a>\n</r>\n');
  });

  it('escapes special characters in text', () => {
    expect(serializeXml({ r: 'a<b&c' }, { format: false })).toBe('<r>a&lt;b&amp;c</r>');
  });

  it('handles null/undefined values', () => {
    expect(serializeXml({ r: null }, { format: false })).toBe('<r/>');
  });

  it('enforces the depth budget before the builder recurses', () => {
    let value: unknown = 'x';
    for (let i = 0; i < 300; i++) value = { a: value };
    expect(() => serializeXml(value, { limits: { maxDepth: 256 } })).toThrow(/deeper/);
  });

  it('enforces the output budget', () => {
    expect(() => serializeXml({ r: 'x'.repeat(500) }, { limits: { maxOutputChars: 100 } })).toThrow(
      /output/,
    );
  });

  it('rejects invalid BigInt or hostile rootName and tag-injection names with INVALID_INPUT', () => {
    expect(() => serializeXml({ a: 1 }, { rootName: 1n as unknown as string })).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    for (const bad of [
      '',
      'x><injected',
      'a b',
      '1root',
      '-root',
      'a/b',
      'a&b',
      'a"b',
      "a'b",
      Object.create(null),
      JSON.parse('{"toString":{},"valueOf":{}}'),
    ]) {
      expect(() => serializeXml({ a: 1 }, { rootName: bad as unknown as string })).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      );
    }
    expect(serializeXml({ a: 1 }, { rootName: 'ns:my_root-1.0', format: false })).toBe(
      '<ns:my_root-1.0><a>1</a></ns:my_root-1.0>',
    );
  });

  it('enforces maxNodes on shared DAGs before building exponential XML output', () => {
    let dag: Record<string, unknown> = { v: 1 };
    for (let i = 0; i < 12; i++) {
      dag = { l: dag, r: dag };
    }
    expect(() => serializeXml(dag, { limits: { maxNodes: 10 } })).toThrow(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
  });

  it('wraps throwing property getters in serialized objects as typed ToolkitError', () => {
    const hostile: Record<string, unknown> = {};
    Object.defineProperty(hostile, 'a', {
      enumerable: true,
      get() {
        throw Object.create(null);
      },
    });
    expect(() => serializeXml(hostile)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
  });
});
