import { afterEach, describe, expect, it, vi } from 'vitest';

const codeOf = async (fn: () => Promise<unknown>): Promise<string> => {
  try {
    await fn();
  } catch (err) {
    return (err as { code?: string }).code ?? 'NO_CODE';
  }
  throw new Error('expected a throw');
};

afterEach(() => {
  vi.doUnmock('turndown');
  vi.resetModules();
});

describe('htmlToMarkdown — with the turndown peer installed (real engine)', () => {
  it('converts headings, lists, emphasis and code', async () => {
    const { htmlToMarkdown } = await import('../src/html-to-markdown.js');
    expect(await htmlToMarkdown('<h1>Hi</h1>')).toBe('# Hi');
    expect(await htmlToMarkdown('<ul><li>a</li><li>b</li></ul>')).toBe('-   a\n-   b');
    expect(await htmlToMarkdown('<p><em>e</em> <strong>s</strong> <code>c</code></p>')).toBe(
      '_e_ **s** `c`',
    );
    expect(await htmlToMarkdown('<pre><code>x=1</code></pre>')).toBe('```\nx=1\n```');
  });

  it('GFM tables WITH a heading row become pipe tables', async () => {
    const { htmlToMarkdown } = await import('../src/html-to-markdown.js');
    const html =
      '<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>';
    const out = await htmlToMarkdown(html);
    expect(out).toContain('| A | B |');
    expect(out).toContain('| --- | --- |');
    expect(out).toContain('| 1 | 2 |');
  });

  it('GFM tables with TH heading row inside tbody or directly in table become pipe tables', async () => {
    const { htmlToMarkdown } = await import('../src/html-to-markdown.js');
    const expected = '| A | B |\n| --- | --- |\n| 1 | 2 |';
    expect(
      await htmlToMarkdown(
        '<table><tbody><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></tbody></table>',
      ),
    ).toBe(expected);
    expect(
      await htmlToMarkdown(
        '<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>',
      ),
    ).toBe(expected);
    // Mixed th/td first row is not a heading row -> stays raw HTML.
    const mixed =
      '<table><tbody><tr><th>A</th><td>B</td></tr><tr><td>1</td><td>2</td></tr></tbody></table>';
    expect(await htmlToMarkdown(mixed)).toBe(mixed);
    // Empty first row is not a heading row -> stays raw HTML.
    const emptyRow = '<table><tbody><tr></tr><tr><td>1</td></tr></tbody></table>';
    expect(await htmlToMarkdown(emptyRow)).toBe(emptyRow);
  });

  it('GFM rule: a table WITHOUT a heading row stays raw HTML', async () => {
    const { htmlToMarkdown } = await import('../src/html-to-markdown.js');
    const html = '<table><tbody><tr><td>1</td></tr></tbody></table>';
    expect(await htmlToMarkdown(html)).toBe(html);
  });

  it('GFM strikethrough (del/s/strike)', async () => {
    const { htmlToMarkdown } = await import('../src/html-to-markdown.js');
    expect(await htmlToMarkdown('<p><del>x</del> <s>y</s> <strike>z</strike></p>')).toBe(
      '~~x~~ ~~y~~ ~~z~~',
    );
  });

  it('GFM task lists become [x]/[ ] items', async () => {
    const { htmlToMarkdown } = await import('../src/html-to-markdown.js');
    const out = await htmlToMarkdown(
      '<ul><li><input type="checkbox" checked> a</li><li><input type="checkbox"> b</li></ul>',
    );
    expect(out).toContain('[x]');
    expect(out).toContain('[ ]');
  });

  it('headingStyle/bulletListMarker/codeBlockStyle pass through to turndown', async () => {
    const { htmlToMarkdown } = await import('../src/html-to-markdown.js');
    expect(await htmlToMarkdown('<h2>T</h2>', { headingStyle: 'setext' })).toBe('T\n-');
    expect(await htmlToMarkdown('<ul><li>a</li></ul>', { bulletListMarker: '*' })).toContain('*');
    expect(await htmlToMarkdown('<pre><code>x</code></pre>', { codeBlockStyle: 'indented' })).toBe(
      '    x',
    );
  });

  it('an injected domParser returning null or an invalid document is MALFORMED_INPUT', async () => {
    const { htmlToMarkdown } = await import('../src/html-to-markdown.js');
    expect(
      await codeOf(() =>
        htmlToMarkdown('<p>x</p>', {
          domParser: { parseFromString: () => ({ getElementById: () => null }) },
        }),
      ),
    ).toBe('MALFORMED_INPUT');
    expect(
      await codeOf(() =>
        htmlToMarkdown('<p>x</p>', {
          domParser: { parseFromString: () => null as never },
        }),
      ),
    ).toBe('MALFORMED_INPUT');
    expect(
      await codeOf(() =>
        htmlToMarkdown('<p>x</p>', {
          domParser: { parseFromString: () => ({}) as never },
        }),
      ),
    ).toBe('MALFORMED_INPUT');
  });

  it('ignores prototype-chain align attributes (constructor, __proto__, toString) in GFM tables', async () => {
    const { htmlToMarkdown } = await import('../src/html-to-markdown.js');
    const html =
      '<table><thead><tr><th align="constructor">A</th><th align="__proto__">B</th><th align="toString">C</th><th align="center">D</th></tr></thead><tbody><tr><td>1</td><td>2</td><td>3</td><td>4</td></tr></tbody></table>';
    const out = await htmlToMarkdown(html);
    expect(out).toContain('| --- | --- | --- | :-: |');
    expect(out).not.toContain('[native code]');
  });

  it('rejects unknown, null, or hostile option values with INVALID_INPUT', async () => {
    const { htmlToMarkdown } = await import('../src/html-to-markdown.js');
    const broken = JSON.parse('{"toString":{},"valueOf":{}}');
    expect(await codeOf(() => htmlToMarkdown('x', { headingStyle: 'weird' as never }))).toBe(
      'INVALID_INPUT',
    );
    expect(await codeOf(() => htmlToMarkdown('x', { headingStyle: null as never }))).toBe(
      'INVALID_INPUT',
    );
    expect(
      await codeOf(() => htmlToMarkdown('x', { headingStyle: Object.create(null) as never })),
    ).toBe('INVALID_INPUT');
    expect(await codeOf(() => htmlToMarkdown('x', { bulletListMarker: '.' as never }))).toBe(
      'INVALID_INPUT',
    );
    expect(await codeOf(() => htmlToMarkdown('x', { bulletListMarker: null as never }))).toBe(
      'INVALID_INPUT',
    );
    expect(await codeOf(() => htmlToMarkdown('x', { bulletListMarker: broken as never }))).toBe(
      'INVALID_INPUT',
    );
    expect(await codeOf(() => htmlToMarkdown('x', { codeBlockStyle: 'tabs' as never }))).toBe(
      'INVALID_INPUT',
    );
    expect(await codeOf(() => htmlToMarkdown('x', { codeBlockStyle: null as never }))).toBe(
      'INVALID_INPUT',
    );
    expect(
      await codeOf(() => htmlToMarkdown('x', { codeBlockStyle: Object.create(null) as never })),
    ).toBe('INVALID_INPUT');
  });

  it('rejects non-string input', async () => {
    const { htmlToMarkdown } = await import('../src/html-to-markdown.js');
    expect(await codeOf(() => htmlToMarkdown(42 as never))).toBe('INVALID_INPUT');
  });

  it('enforces input and output budgets', async () => {
    const { htmlToMarkdown } = await import('../src/html-to-markdown.js');
    expect(
      await codeOf(() => htmlToMarkdown('x'.repeat(100), { limits: { maxInputChars: 10 } })),
    ).toBe('LIMIT_EXCEEDED');
    expect(await htmlToMarkdown('<h1>x</h1>', { limits: { maxOutputChars: 3 } })).toBe('# x');
    expect(
      await codeOf(() => htmlToMarkdown('<h1>x</h1>', { limits: { maxOutputChars: 2 } })),
    ).toBe('LIMIT_EXCEEDED');
    expect(await codeOf(() => htmlToMarkdown('x', null as never))).toBe('INVALID_INPUT');
    expect(await codeOf(() => htmlToMarkdown('<p>x</p>', { domParser: {} as never }))).toBe(
      'INVALID_INPUT',
    );
  });
});

describe('htmlToMarkdown — ENGINE_MISSING when the peer is absent', () => {
  it('a failing module resolution becomes a typed ENGINE_MISSING', async () => {
    vi.resetModules();
    vi.doMock('turndown', () => {
      throw new Error("Cannot find module 'turndown'");
    });
    const { htmlToMarkdown } = await import('../src/html-to-markdown.js');
    expect(await codeOf(() => htmlToMarkdown('<p>x</p>'))).toBe('ENGINE_MISSING');
  });

  it('an installed-but-unusable export also yields ENGINE_MISSING', async () => {
    vi.resetModules();
    // `default` present but not a constructor — wrong-shape install.
    vi.doMock('turndown', () => ({ default: 'not-a-class' }));
    const { htmlToMarkdown } = await import('../src/html-to-markdown.js');
    expect(await codeOf(() => htmlToMarkdown('<p>x</p>'))).toBe('ENGINE_MISSING');
  });
});
