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
  vi.doUnmock('marked');
  vi.resetModules();
});

describe('markdownToHtml — with the marked peer installed (real engine)', () => {
  it('converts markdown to HTML', async () => {
    const { markdownToHtml } = await import('../src/markdown.js');
    expect(await markdownToHtml('# Hi')).toBe('<h1>Hi</h1>\n');
    expect(await markdownToHtml('**b** and `c`')).toBe(
      '<p><strong>b</strong> and <code>c</code></p>\n',
    );
  });

  it('SAFE MODE: raw HTML is escaped, never emitted', async () => {
    const { markdownToHtml } = await import('../src/markdown.js');
    const out = await markdownToHtml('<script>alert(1)</script>');
    expect(out).not.toContain('<script');
    expect(out).toContain('&lt;script&gt;');
  });

  it('SAFE MODE: dangerous link/image schemes are demoted to text', async () => {
    const { markdownToHtml } = await import('../src/markdown.js');
    for (const src of [
      '[x](javascript:alert(1))',
      '[x](JaVaScRiPt:alert(1))',
      '[x](data:text/html,<script>)',
      '[x](vbscript:msgbox)',
      '[x](#frag)',
    ]) {
      const out = await markdownToHtml(src);
      expect(out, src).not.toMatch(/javascript:|data:|vbscript:|#frag/);
      expect(out, src).not.toContain('<a ');
    }
    expect(await markdownToHtml('![a](javascript:x)')).toBe('<p>a</p>\n');
  });

  it('SAFE MODE: http(s)/mailto/root-relative links get rel hardening', async () => {
    const { markdownToHtml } = await import('../src/markdown.js');
    const out = await markdownToHtml('[x](https://e.com) [m](mailto:a@b.c) [/r](/rel)');
    expect(out).toContain('href="https://e.com"');
    expect(out).toContain('rel="noopener noreferrer nofollow"');
    expect(out).toContain('href="mailto:a@b.c"');
    expect(out).toContain('href="/rel"');
  });

  it('allowRawHtml WITHOUT a sanitize hook fails closed with INVALID_INPUT', async () => {
    const { markdownToHtml } = await import('../src/markdown.js');
    expect(await codeOf(() => markdownToHtml('<b>x</b>', { allowRawHtml: true }))).toBe(
      'INVALID_INPUT',
    );
  });

  it('allowRawHtml WITH a sanitize hook applies the caller sanitizer', async () => {
    const { markdownToHtml } = await import('../src/markdown.js');
    const out = await markdownToHtml('<b onclick="evil()">x</b>', {
      allowRawHtml: true,
      sanitize: (html) => html.replace(/ onclick="[^"]*"/g, ''),
    });
    expect(out).toContain('<b>');
    expect(out).not.toContain('onclick');
  });

  it('escapeHtml covers the five breaking characters', async () => {
    const { escapeHtml } = await import('../src/markdown.js');
    expect(escapeHtml(`<>&"'`)).toBe('&lt;&gt;&amp;&quot;&#39;');
  });

  it('rejects non-string input with INVALID_INPUT', async () => {
    const { markdownToHtml } = await import('../src/markdown.js');
    expect(await codeOf(() => markdownToHtml(5 as never))).toBe('INVALID_INPUT');
  });

  it('enforces input and output budgets', async () => {
    const { markdownToHtml } = await import('../src/markdown.js');
    expect(
      await codeOf(() => markdownToHtml('x'.repeat(100), { limits: { maxInputChars: 10 } })),
    ).toBe('LIMIT_EXCEEDED');
    expect(await codeOf(() => markdownToHtml('# x', { limits: { maxOutputChars: 3 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
  });

  it('rejects invalid limits', async () => {
    const { markdownToHtml } = await import('../src/markdown.js');
    expect(await codeOf(() => markdownToHtml('x', { limits: { maxInputChars: 0 } }))).toBe(
      'INVALID_INPUT',
    );
    expect(await codeOf(() => markdownToHtml('x', null as never))).toBe('INVALID_INPUT');
    expect(await codeOf(() => markdownToHtml('x', { allowRawHtml: 'false' as never }))).toBe(
      'INVALID_INPUT',
    );
    expect(await codeOf(() => markdownToHtml('x', { gfm: 'true' as never }))).toBe('INVALID_INPUT');
    expect(await codeOf(() => markdownToHtml('x', { breaks: 1 as never }))).toBe('INVALID_INPUT');
    expect(
      await codeOf(() =>
        markdownToHtml('x', { allowRawHtml: true, sanitize: (() => 42) as never }),
      ),
    ).toBe('INVALID_INPUT');
  });

  it('escapeHtml validates input and enforces default and custom limits consistently', async () => {
    const { escapeHtml } = await import('../src/markdown.js');
    expect(() => escapeHtml(42 as never)).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => escapeHtml('x', null as never)).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => escapeHtml('"""', { limits: { maxOutputChars: 18 } })).not.toThrow();
    expect(() => escapeHtml('"""', { limits: { maxOutputChars: 17 } })).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );

    // Default options match `{}`: default 5M input and 25M output caps apply even when omitted.
    expect(() => escapeHtml('a'.repeat(5_000_001))).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
    expect(() => escapeHtml('a'.repeat(5_000_001), {})).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
    let caught: { code?: string; details?: Record<string, unknown> } | undefined;
    try {
      escapeHtml('"'.repeat(5_000_000));
    } catch (err) {
      caught = err as { code?: string; details?: Record<string, unknown> };
    }
    expect(caught?.code).toBe('LIMIT_EXCEEDED');
    expect(caught?.details?.maxOutputChars).toBe(25_000_000);
    expect(caught?.details?.outputChars).toBeLessThan(25_000_010);
  });
});

describe('markdownToHtml — ENGINE_MISSING when the peer is absent', () => {
  it('a failing module resolution becomes a typed ENGINE_MISSING, not a raw error', async () => {
    vi.resetModules();
    vi.doMock('marked', () => {
      throw new Error("Cannot find module 'marked'");
    });
    const { markdownToHtml } = await import('../src/markdown.js');
    const code = await codeOf(() => markdownToHtml('# x'));
    expect(code).toBe('ENGINE_MISSING');
  });

  it('an installed-but-unusable export also yields ENGINE_MISSING', async () => {
    vi.resetModules();
    // `Marked` present but not a constructor — the "wrong shape installed"
    // case. (A factory omitting the export entirely is intercepted by
    // vitest's own mock validation, which throws its own error before our
    // code ever sees the module — the import-failure branch above covers
    // the absent-peer case.)
    vi.doMock('marked', () => ({ Marked: 'not-a-class' }));
    const { markdownToHtml } = await import('../src/markdown.js');
    const code = await codeOf(() => markdownToHtml('# x'));
    expect(code).toBe('ENGINE_MISSING');
  });
});
