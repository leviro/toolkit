import { describe, expect, it } from 'vitest';
import { sanitizeFilename, sourceStem } from '../src/filename.js';

describe('sanitizeFilename', () => {
  it('sanitizes an Arabic filename with suffix and extension', () => {
    expect(sanitizeFilename('../../عقد الإيجار 2026.pdf', { suffix: 'split', ext: '.pdf' })).toBe(
      'عقد الإيجار 2026-split.pdf',
    );
  });

  it('treats backslashes as separators (Windows uploads)', () => {
    expect(sanitizeFilename('C:\\Users\\me\\تقرير.docx', { ext: '.docx' })).toBe('تقرير.docx');
  });

  it('strips control characters and collapses whitespace', () => {
    expect(sanitizeFilename('my\u0000file\u0007   name\u001f.pdf', { ext: '.pdf' })).toBe(
      'my file name.pdf',
    );
  });

  it('replaces Windows-reserved punctuation (separators split the basename)', () => {
    // `/` and `\` are separators, so only the last component survives.
    expect(sanitizeFilename('a<b>c:d"e/f\\g|h?i*j;k.pdf', { ext: '.pdf' })).toBe('g h i j k.pdf');
  });

  it('drops leading dots and trailing dots/spaces', () => {
    expect(sanitizeFilename('...secret.pdf', { ext: '.pdf' })).toBe('secret.pdf');
    expect(sanitizeFilename('name...   .pdf', { ext: '.pdf' })).toBe('name.pdf');
  });

  it('falls back when nothing usable survives, dropping the suffix', () => {
    expect(
      sanitizeFilename('***.pdf', { suffix: 'merged', ext: '.pdf', fallback: 'document' }),
    ).toBe('document.pdf');
    expect(sanitizeFilename(null, { ext: '.pdf' })).toBe('download.pdf');
    expect(sanitizeFilename('', { ext: '.pdf' })).toBe('download.pdf');
  });

  it('keeps version numbers when from is text', () => {
    expect(sanitizeFilename('Acme v2.0', { ext: '.txt', from: 'text' })).toBe('Acme v2.0.txt');
    // ...and loses them through the filename path, which is why `from` exists.
    expect(sanitizeFilename('Acme v2.0', { ext: '.txt' })).toBe('Acme v2.txt');
  });

  it('clamps overlong stems to 100 characters', () => {
    const long = 'a'.repeat(250);
    const out = sanitizeFilename(long, { ext: '.pdf' });
    expect(out).toBe(`${'a'.repeat(100)}.pdf`);
  });

  it('normalizes the extension: adds dot, lowercases, strips junk', () => {
    expect(sanitizeFilename('report', { ext: 'PDF' })).toBe('report.pdf');
    expect(sanitizeFilename('report', { ext: '.TAR.GZ' })).toBe('report.tar.gz');
    expect(sanitizeFilename('report')).toBe('report');
  });

  it('appends suffix without decoration when no source name exists', () => {
    expect(sanitizeFilename(undefined, { suffix: 'split', ext: '.pdf', fallback: 'output' })).toBe(
      'output.pdf',
    );
  });
});

describe('sourceStem', () => {
  it('strips directory and extension', () => {
    expect(sourceStem('/a/b/contract.pdf')).toBe('contract');
    expect(sourceStem('عقد.docx')).toBe('عقد');
  });

  it('returns empty string for unusable input', () => {
    expect(sourceStem(null)).toBe('');
    expect(sourceStem('')).toBe('');
    expect(sourceStem('...')).toBe('');
  });
});

describe('sanitizeFilename — ReDoS regression (CodeQL js/polynomial-redos)', () => {
  // The old `/[\s.]+$/` trim backtracked quadratically: on n tabs followed by
  // a non-matching character, every start position inside the tab run was
  // tried and backtracked in O(n). 200k tabs took seconds; the linear trim
  // scans take microseconds.
  it('trims a 200k-tab run followed by a letter in linear time', () => {
    const name = `${'x'.repeat(100)}.${'\t'.repeat(200_000)}y.pdf`;
    const t = performance.now();
    const out = sanitizeFilename(name, { ext: '.pdf' });
    const ms = performance.now() - t;
    expect(ms).toBeLessThan(250);
    expect(out.endsWith('.pdf')).toBe(true);
    expect(out).not.toContain('\t');
  });

  it('trims a 200k-space run between stem and extension', () => {
    const name = `report${' '.repeat(200_000)}.pdf`;
    const t = performance.now();
    const out = sanitizeFilename(name, { ext: '.pdf' });
    expect(performance.now() - t).toBeLessThan(250);
    expect(out).toBe('report.pdf');
  });

  it('trailing dot/space trim still matches the old regex semantics', () => {
    expect(sanitizeFilename('name...   ', { ext: '.pdf' })).toBe('name.pdf');
    // sourceStem cuts at the LAST dot: '...name' leaves just '.', which is all
    // trimmable → empty stem → fallback. Identical before and after the fix.
    expect(sanitizeFilename('...name', { ext: '.pdf' })).toBe('download.pdf');
    // Whitespace collapses first, so the tab becomes a space, then the
    // trailing dots trim: 'a. b.. ' → 'a. b'.
    expect(sanitizeFilename('a.\t b..', { ext: '' })).toBe('a. b');
  });
});
