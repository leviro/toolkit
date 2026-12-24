import { describe, expect, it } from 'vitest';
import type { SeoMetaInput } from '../src/seo.js';
import { buildSeoMetaTags } from '../src/seo.js';

const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    return (err as { code?: string }).code ?? 'NO_CODE';
  }
  throw new Error('expected a throw');
};

const base: SeoMetaInput = {
  siteName: 'Leviro Toolkit',
  pageTitle: 'Text Tools',
  description: 'Pure text tools for the web and the server.',
  url: 'https://example.com/text',
  imageUrl: 'https://example.com/og.png',
  author: 'Leviro',
  twitterHandle: '@leviro',
};

describe('buildSeoMetaTags', () => {
  it('emits the primary, Open Graph and Twitter tag blocks in order', () => {
    const out = buildSeoMetaTags(base);
    expect(out).toContain('<!-- Primary Meta Tags -->');
    expect(out).toContain('<title>Text Tools</title>');
    expect(out).toContain(
      '<meta name="description" content="Pure text tools for the web and the server.">',
    );
    expect(out).toContain('<!-- Open Graph / Facebook -->');
    expect(out).toContain('<meta property="og:image" content="https://example.com/og.png">');
    expect(out).toContain('<!-- Twitter -->');
    expect(out).toContain('<meta name="twitter:creator" content="@leviro">');
    const primary = out.indexOf('<!-- Primary Meta Tags -->');
    const og = out.indexOf('<!-- Open Graph / Facebook -->');
    const twitter = out.indexOf('<!-- Twitter -->');
    expect(primary).toBeLessThan(og);
    expect(og).toBeLessThan(twitter);
  });

  it('omits twitter:creator when the handle is empty', () => {
    const out = buildSeoMetaTags({ ...base, twitterHandle: '' });
    expect(out).not.toContain('twitter:creator');
  });

  it('extracts keywords: lowercase, stop-words out, deduped, capped at 10', () => {
    const out = buildSeoMetaTags({
      ...base,
      description:
        'the and of tools tool tools Tool TOOL text text texts alpha beta gamma delta epsilon zeta eta theta iota kappa',
    });
    const line = out.split('\n').find((l) => l.startsWith('<meta name="keywords"'));
    expect(line).toBeDefined();
    const keywords = line?.match(/content="([^"]*)"/)?.[1] ?? '';
    const list = keywords.split(', ');
    expect(list).not.toContain('the');
    expect(list).not.toContain('and');
    expect(list).not.toContain('of');
    expect(new Set(list).size).toBe(list.length);
    expect(list.length).toBeLessThanOrEqual(10);
    expect(list).toContain('tools');
  });

  it('LOAD-BEARING SECURITY: every interpolated field is HTML-escaped', () => {
    const evil = '"><script>alert(1)</script>';
    const out = buildSeoMetaTags({
      ...base,
      pageTitle: evil,
      description: evil,
      url: evil,
      imageUrl: evil,
      author: evil,
      twitterHandle: evil,
      siteName: evil,
    });
    // No raw tag can survive in any attribute or text node.
    expect(out).not.toContain('<script');
    expect(out).not.toContain('</script>');
    expect(out).toContain('&lt;script&gt;');
    expect(out).toContain('&quot;');
    // Attribute-count sanity: every content="..." still terminates properly.
    for (const line of out.split('\n')) {
      if (line.includes('content="')) {
        expect((line.match(/"/g) ?? []).length % 2).toBe(0);
      }
    }
  });
});

describe('buildSeoMetaTags — errors and limits', () => {
  it('rejects a non-object payload with INVALID_INPUT', () => {
    expect(codeOf(() => buildSeoMetaTags(null as never))).toBe('INVALID_INPUT');
    expect(codeOf(() => buildSeoMetaTags('text' as never))).toBe('INVALID_INPUT');
    expect(codeOf(() => buildSeoMetaTags([] as never))).toBe('INVALID_INPUT');
  });

  it('rejects missing or non-string fields with INVALID_INPUT', () => {
    expect(codeOf(() => buildSeoMetaTags({ ...base, pageTitle: 5 as never }))).toBe(
      'INVALID_INPUT',
    );
    const { siteName: _drop, ...partial } = base;
    expect(codeOf(() => buildSeoMetaTags(partial as never))).toBe('INVALID_INPUT');
  });

  it('rejects an oversized field with LIMIT_EXCEEDED', () => {
    expect(
      codeOf(() =>
        buildSeoMetaTags(
          { ...base, description: 'x'.repeat(100) },
          { limits: { maxInputChars: 10 } },
        ),
      ),
    ).toBe('LIMIT_EXCEEDED');
  });

  it('enforces maxOutputChars on escaping and multi-tag amplification', () => {
    const amplified = { ...base, pageTitle: '"'.repeat(40) };
    const exact = buildSeoMetaTags(amplified);
    expect(buildSeoMetaTags(amplified, { limits: { maxOutputChars: exact.length } })).toBe(exact);
    expect(
      codeOf(() => buildSeoMetaTags(amplified, { limits: { maxOutputChars: exact.length - 1 } })),
    ).toBe('LIMIT_EXCEEDED');
  });

  it('rejects malformed options with INVALID_INPUT', () => {
    expect(codeOf(() => buildSeoMetaTags(base, null as never))).toBe('INVALID_INPUT');
    expect(codeOf(() => buildSeoMetaTags(base, [] as never))).toBe('INVALID_INPUT');
  });
});
