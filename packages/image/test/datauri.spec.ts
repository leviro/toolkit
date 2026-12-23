import { describe, expect, it } from 'vitest';
import { dataUriToBytes, imageToDataUri } from '../src/datauri.js';
import { fakePdf, fakePng } from './builders.js';

const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    return (err as { code?: string }).code ?? 'NO_CODE';
  }
  return 'NO_THROW';
};

const pngUri = `data:image/png;base64,${btoa(String.fromCharCode(...fakePng()))}`;

describe('imageToDataUri', () => {
  it('sniffs the MIME from magic bytes, not from a name', async () => {
    const uri = await imageToDataUri(fakePng());
    expect(uri.startsWith('data:image/png;base64,')).toBe(true);
    expect(uri.length).toBeGreaterThan('data:image/png;base64,'.length);
  });

  it('a non-image or unknown input is UNSUPPORTED_FORMAT', async () => {
    await expect(imageToDataUri(fakePdf())).rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT' });
    await expect(imageToDataUri(Uint8Array.of(1, 2, 3, 4))).rejects.toMatchObject({
      code: 'UNSUPPORTED_FORMAT',
    });
  });

  it('bad budgets are INVALID_INPUT; oversize is LIMIT_EXCEEDED', async () => {
    await expect(imageToDataUri(fakePng(), { maxBytes: 0 })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(imageToDataUri(fakePng(), { maxBytes: 4 })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    });
  });
});

describe('dataUriToBytes — round trip', () => {
  it('decodes what imageToDataUri encoded, byte-identical', async () => {
    const uri = await imageToDataUri(fakePng());
    const out = dataUriToBytes(uri);
    expect(out.mime).toBe('image/png');
    expect(Buffer.from(out.bytes)).toEqual(Buffer.from(fakePng()));
  });

  it('tolerates surrounding whitespace', () => {
    const out = dataUriToBytes(`  ${pngUri}\n`);
    expect(out.bytes.length).toBe(fakePng().length);
  });
});

describe('dataUriToBytes — strict parsing', () => {
  const bad = (uri: string): string => codeOf(() => dataUriToBytes(uri));

  it('missing data: scheme is MALFORMED_INPUT', () => {
    expect(bad('http://example.com/x.png')).toBe('MALFORMED_INPUT');
    expect(bad('')).toBe('MALFORMED_INPUT');
  });

  it('missing ;base64, marker is MALFORMED_INPUT (plain URIs are not accepted)', () => {
    expect(bad('data:image/png,hello')).toBe('MALFORMED_INPUT');
    expect(bad('data:image/png;charset=utf-8;base64,YWJj')).toBe('MALFORMED_INPUT');
  });

  it('a non-image MIME is MALFORMED_INPUT', () => {
    expect(bad('data:text/html;base64,PGI+')).toBe('MALFORMED_INPUT');
    expect(bad('data:;base64,YWJj')).toBe('MALFORMED_INPUT');
    expect(bad('data:image/../../etc;base64,YWJj')).toBe('MALFORMED_INPUT');
  });

  it('malformed base64 payloads are MALFORMED_INPUT', () => {
    expect(bad('data:image/png;base64,')).toBe('MALFORMED_INPUT'); // empty
    expect(bad('data:image/png;base64,YWJj ZWY=')).toBe('MALFORMED_INPUT'); // whitespace
    expect(bad('data:image/png;base64,YWJj_XlZ')).toBe('MALFORMED_INPUT'); // url-safe alphabet
    expect(bad('data:image/png;base64,YWJjZA')).toBe('MALFORMED_INPUT'); // length % 4 ≠ 0
    expect(bad('data:image/png;base64,YW=ji=')).toBe('MALFORMED_INPUT'); // '=' mid-string
    expect(bad('data:image/png;base64,YWJjY2M='.concat('==='))).toBe('MALFORMED_INPUT'); // >2 pad
  });

  it('a non-string input is INVALID_INPUT', () => {
    expect(codeOf(() => dataUriToBytes(42 as unknown as string))).toBe('INVALID_INPUT');
    expect(codeOf(() => dataUriToBytes(null as unknown as string))).toBe('INVALID_INPUT');
  });

  it('expectedMime mismatch is UNSUPPORTED_FORMAT; a match passes', () => {
    expect(codeOf(() => dataUriToBytes(pngUri, { expectedMime: 'image/jpeg' }))).toBe(
      'UNSUPPORTED_FORMAT',
    );
    expect(codeOf(() => dataUriToBytes(pngUri, { expectedMime: 'image/png' }))).not.toBe(
      'UNSUPPORTED_FORMAT',
    );
  });
});

describe('dataUriToBytes — budgets before allocation', () => {
  it('the URI length is capped BEFORE decoding (no atob on a 2 GB string)', () => {
    expect(codeOf(() => dataUriToBytes(pngUri, { maxUriLength: 10 }))).toBe('LIMIT_EXCEEDED');
  });

  it('a decoded payload over maxBytes is LIMIT_EXCEEDED', () => {
    expect(codeOf(() => dataUriToBytes(pngUri, { maxBytes: 4 }))).toBe('LIMIT_EXCEEDED');
  });

  it('a non-positive budget is INVALID_INPUT, never "limit disabled"', () => {
    expect(codeOf(() => dataUriToBytes(pngUri, { maxBytes: 0 }))).toBe('INVALID_INPUT');
    expect(codeOf(() => dataUriToBytes(pngUri, { maxUriLength: -1 }))).toBe('INVALID_INPUT');
    expect(codeOf(() => dataUriToBytes(pngUri, { maxUriLength: 1.5 }))).toBe('INVALID_INPUT');
  });
});
