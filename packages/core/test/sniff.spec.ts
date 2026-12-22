import { describe, expect, it } from 'vitest';
import { sniffFormat } from '../src/sniff.js';
import { pixelBombPng, tinyPdf } from './helpers/zip-builder.js';

describe('sniffFormat', () => {
  it('detects PDF', () => {
    expect(sniffFormat(tinyPdf())).toEqual({
      category: 'pdf',
      mime: 'application/pdf',
      ext: '.pdf',
    });
  });

  it('detects PNG including the pixel bomb header', () => {
    expect(sniffFormat(pixelBombPng())?.category).toBe('png');
  });

  it('detects JPEG', () => {
    expect(sniffFormat(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))?.category).toBe('jpeg');
  });

  it('detects ZIP (office formats land here; parts check is assertOfficeArchive)', () => {
    expect(sniffFormat(Uint8Array.from([0x50, 0x4b, 0x03, 0x04]))?.category).toBe('zip');
  });

  it('detects GIF and gzip', () => {
    expect(sniffFormat(Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))?.category).toBe(
      'gif',
    );
    expect(sniffFormat(Uint8Array.from([0x1f, 0x8b, 0x08]))?.category).toBe('gzip');
  });

  it('detects WebP via RIFF....WEBP', () => {
    const bytes = new TextEncoder().encode('RIFFxxxxWEBPWEBP');
    expect(sniffFormat(bytes)?.category).toBe('webp');
  });

  it('returns null for unknown and short input', () => {
    expect(sniffFormat(new TextEncoder().encode('hello world'))).toBeNull();
    expect(sniffFormat(new Uint8Array(2))).toBeNull();
    expect(sniffFormat(new Uint8Array(0))).toBeNull();
  });

  it('does not mistake RIFF without WEBP for WebP', () => {
    const bytes = new TextEncoder().encode('RIFFxxxxAVI LIST');
    expect(sniffFormat(bytes)).toBeNull();
  });
});
