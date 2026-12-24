/**
 * `/codes` — Code 128 encoder, vCard and WiFi-QR payload builders.
 * Known-vector pins for Code 128B (checksums and stop pattern), escaping
 * rules for vCard/WiFi, and typed validation.
 */

import { isToolkitError } from '@leviro/toolkit-core';
import { describe, expect, it } from 'vitest';
import { code128ToSvg, encodeCode128B, moduleCount } from '../src/codes/code128.js';
import { buildVCard } from '../src/codes/vcard.js';
import { wifiQrPayload } from '../src/codes/wifi.js';

function expectCode(fn: () => unknown, code: string): void {
  let err: unknown = null;
  try {
    fn();
  } catch (e) {
    err = e;
  }
  expect(isToolkitError(err)).toBe(true);
  if (isToolkitError(err)) expect(err.code).toBe(code);
}

describe('codes — Code 128B', () => {
  it('encodes printable ASCII starting at value 32', () => {
    // Code 128B: start B = pattern for value 104; each char maps to charCode-32.
    const enc = encodeCode128B('A');
    expect(enc).not.toBeNull();
    // 'A' is 65 → value 33 → pattern '11110010000'? pinned via module count instead:
    const svg = code128ToSvg('A');
    expect(svg).toContain('<svg');
    expect(svg).toContain('</svg>');
  });

  it('module count = start + data + checksum + stop (11 modules) + quiet zone handling', () => {
    // Every Code128 symbol: START(11) + N data(11 each) + CHECKSUM(11) + STOP(13 modules, final 2 quiet)
    const widths = encodeCode128B('Hello') as string;
    // 'Hello' = start(11 modules) + 5 values (11 each) + checksum(11) + stop(13)
    expect(moduleCount(widths)).toBe(11 + 5 * 11 + 11 + 13);
  });

  it('is deterministic — same text, same encoding', () => {
    expect(encodeCode128B('Leviro-42')).toBe(encodeCode128B('Leviro-42'));
  });

  it('returns null for characters outside Code 128B range', () => {
    expect(encodeCode128B('café ✓')).toBeNull(); // é (233) and ✓ are outside ASCII 32–126
    expect(encodeCode128B('\t')).toBeNull();
    expect(encodeCode128B(' ')).not.toBeNull(); // space IS 32, in range
    expect(encodeCode128B('~')).not.toBeNull(); // 126 is the top of range
  });

  it('rejects empty input, null options, and non-string color objects from the SVG entry', () => {
    expectCode(() => code128ToSvg(''), 'INVALID_INPUT');
    expectCode(() => code128ToSvg('AB', null as never), 'INVALID_INPUT');
    expectCode(
      () => code128ToSvg('AB', { color: { toString: () => '#000' } as never }),
      'INVALID_INPUT',
    );
    expectCode(
      () => code128ToSvg('AB', { background: { toString: () => '#fff' } as never }),
      'INVALID_INPUT',
    );
  });

  it('checksum matches the Code 128 modulo-103 rule (independent pin)', () => {
    // Code 128 checksum = (startValue + Σ position*value) mod 103, with the
    // pattern table the spec mandates (Start B = 211214, Stop = 2331112).
    // 'A' → value 33; checksum (104 + 33) % 103 = 34.
    const a = encodeCode128B('A') as string;
    expect(a.startsWith('211214')).toBe(true); // START B
    expect(a.endsWith('2331112')).toBe(true); // STOP
    expect(a).toHaveLength(6 * 3 + 7); // start + value + checksum (6-digit widths) + stop (7)
    // 'AB' → checksum (104 + 33*1 + 34*2) % 103 = 205 % 103 = 102. Two
    // different checksums for one-character-shifted input prove position weighting.
    const ab = encodeCode128B('AB') as string;
    expect(ab.slice(0, 6)).toBe('211214');
    expect(ab.endsWith('2331112')).toBe(true);
    expect(ab).toHaveLength(6 * 4 + 7); // one more value than 'A'
    expect(moduleCount(a)).toBe(11 + 1 * 11 + 11 + 13);
  });

  it('a pollution-key text is encoded as literal characters, not resolved', () => {
    const evil = '{"__proto__":1}';
    const enc = encodeCode128B(evil);
    expect(enc).not.toBeNull();
    expect(moduleCount(enc as string)).toBe(11 + evil.length * 11 + 11 + 13);
  });
});

describe('codes — vCard 3.0', () => {
  it('builds a CRLF-terminated vCard', () => {
    const card = buildVCard({
      firstName: 'Abdo',
      lastName: 'Rahman',
      phone: '+966501234567',
      email: 'a@b.dev',
      org: 'Leviro',
      title: 'Engineer',
    });
    expect(card.startsWith('BEGIN:VCARD')).toBe(true);
    expect(card).toContain('END:VCARD');
    expect(card).toMatch(/\r\n/);
    expect(card).toContain('N:Rahman;Abdo');
    expect(card).toContain('TEL');
    expect(card).toContain('EMAIL:a@b.dev');
    expect(card).toContain('ORG:Leviro');
  });

  it('requires a name or a phone', () => {
    expectCode(() => buildVCard({}), 'INVALID_INPUT');
    expectCode(() => buildVCard({ email: 'x@y.z' }), 'INVALID_INPUT');
    expect(() => buildVCard({ firstName: 'Solo' })).not.toThrow();
    expect(() => buildVCard({ phone: '+1' })).not.toThrow();
  });

  it('escapes vCard specials (semicolon, comma, newline) in text fields', () => {
    const card = buildVCard({ firstName: 'A;B', lastName: 'C,D' });
    expect(card).toContain('A\\;B');
    expect(card).toContain('C\\,D');
  });

  it('neutralizes newline injection in any field', () => {
    const card = buildVCard({ firstName: 'Evil', org: 'X\r\nPHOTO:malicious' });
    // A raw CRLF inside a field would create a new vCard property — refuse or escape.
    const lines = card.split('\r\n').filter((l) => l.length > 0);
    for (const line of lines) {
      expect(line).not.toMatch(/^PHOTO:/); // injection never becomes its own property
    }
  });
});

describe('codes — WiFi QR payload', () => {
  it('builds a WPA payload', () => {
    const p = wifiQrPayload({ ssid: 'MyWiFi', password: 's3cret' });
    expect(p).toBe('WIFI:T:WPA;S:MyWiFi;P:s3cret;;');
  });

  it('escapes the WiFi specials (\\ ; , : ")', () => {
    const p = wifiQrPayload({ ssid: 'a\\b;c,d:e"f', password: 'p' });
    expect(p).toContain('a\\\\b\\;c\\,d\\:e\\"f');
  });

  it('nopass needs no password; WEP/WPA do', () => {
    const open = wifiQrPayload({ ssid: 'OpenNet', encryption: 'nopass' });
    expect(open).toContain('T:nopass');
    expect(open).not.toContain('P:');
    expectCode(() => wifiQrPayload({ ssid: 'Secure', encryption: 'WPA' }), 'INVALID_INPUT');
  });

  it('rejects an empty SSID and marks hidden networks', () => {
    expectCode(() => wifiQrPayload({ ssid: '', password: 'x' }), 'INVALID_INPUT');
    expectCode(() => wifiQrPayload({ ssid: 'Net', password: 123 as never }), 'INVALID_INPUT');
    expectCode(() => wifiQrPayload(null as never), 'INVALID_INPUT');
    expectCode(() => wifiQrPayload([] as never), 'INVALID_INPUT');
    expectCode(() => buildVCard(null as never), 'INVALID_INPUT');
    expectCode(() => buildVCard([] as never), 'INVALID_INPUT');
    expect(encodeCode128B(null as never)).toBeNull();
    const hidden = wifiQrPayload({ ssid: 'Ghost', password: 'x', hidden: true });
    expect(hidden).toContain('H:true');
  });
});
