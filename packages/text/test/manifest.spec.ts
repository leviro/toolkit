import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import textDescriptors from '../src/manifest.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
  name: string;
};

describe('manifest — ToolDescriptor catalog', () => {
  it('every descriptor carries the shared identity fields and accurate purity', () => {
    const peerIds = new Set(['text.markdownToHtml', 'text.htmlToMarkdown']);
    for (const d of textDescriptors) {
      expect(d.id).toMatch(/^text\.[a-zA-Z]+$/);
      expect(d.package).toBe(pkg.name);
      expect(d.version).toBe(pkg.version);
      expect(d.runtimes).toEqual(['browser', 'node', 'worker']);
      expect(d.pure).toBe(!peerIds.has(d.id));
      expect(d.inputSchema).toBeTypeOf('object');
      expect(d.defaultLimits).toMatchObject({
        maxInputChars: 5_000_000,
        maxOutputChars: 25_000_000,
        maxLines: 200_000,
        maxLinesPerSide: 2_000,
      });
    }
  });

  it('ids are unique and stable (a catalog keyed by id must not collide)', () => {
    const ids = textDescriptors.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain('text.markdownToWhatsapp');
    expect(ids).toContain('text.findReplace');
    expect(ids).toContain('text.markdownToHtml');
    expect(ids).toContain('text.htmlToMarkdown');
  });

  it('covers every 0.2.0 public operation', () => {
    const ids = new Set(textDescriptors.map((d) => d.id));
    for (const id of [
      'text.convertCase',
      'text.transformLines',
      'text.francoToArabic',
      'text.arabicToFranco',
      'text.diffLines',
      'text.slugify',
      'text.formatSql',
      'text.minifySql',
      'text.minifyCss',
      'text.beautifyCss',
      'text.morseEncode',
      'text.morseDecode',
      'text.buildSeoMetaTags',
      'text.findReplace',
      'text.fancyText',
      'text.normalizeForMatching',
      'text.tokenize',
    ]) {
      expect(ids.has(id), id).toBe(true);
    }
  });

  it('the peer-engine descriptors name their engine and subpath', () => {
    const md = textDescriptors.find((d) => d.id === 'text.markdownToHtml');
    const h2m = textDescriptors.find((d) => d.id === 'text.htmlToMarkdown');
    expect(md).toBeDefined();
    expect(h2m).toBeDefined();
    expect(String((md?.inputSchema as { $comment?: string } | undefined)?.$comment)).toContain(
      'marked',
    );
    expect(String((h2m?.inputSchema as { $comment?: string } | undefined)?.$comment)).toContain(
      'turndown',
    );
  });

  it('findReplace advertises literal-only (no user regex)', () => {
    const fr = textDescriptors.find((d) => d.id === 'text.findReplace');
    expect(fr).toBeDefined();
    expect(String((fr?.inputSchema as { $comment?: string } | undefined)?.$comment)).toContain(
      'no regex mode',
    );
  });
});
