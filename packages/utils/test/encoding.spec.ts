/**
 * `/encoding` — base64, binary-text, number bases, JWT (decode-only), URL.
 * Round-trips plus the known-value pins, the byte/char caps typed BEFORE
 * decoding work happens, and adversarial inputs (non-UTF-8 bytes, oversized
 * segments, pollution keys in query params).
 */

import { isToolkitError } from '@leviro/toolkit-core';
import { describe, expect, it, vi } from 'vitest';
import {
  base64Decode,
  base64DecodeBytes,
  base64Encode,
  DEFAULT_MAX_BASE64_INPUT_BYTES,
} from '../src/encoding/base64.js';
import {
  bytesFormatToText,
  DEFAULT_MAX_BYTE_FORMAT_CHARS,
  textToBytesFormat,
} from '../src/encoding/binary-text.js';
import { decodeJwt } from '../src/encoding/jwt.js';
import { convertNumberBase, DEFAULT_MAX_DIGITS } from '../src/encoding/number-base.js';
import { decodeQueryParams, encodeQueryParams, urlDecode, urlEncode } from '../src/encoding/url.js';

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

function b64url(json: unknown): string {
  return base64Encode(JSON.stringify(json))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

describe('encoding — base64', () => {
  it('matches the standard test vectors', () => {
    expect(base64Encode('hello')).toBe('aGVsbG8=');
    expect(base64Encode('')).toBe('');
    expect(base64Encode('foobar')).toBe('Zm9vYmFy');
    expect(base64Decode('aGVsbG8=')).toBe('hello');
  });

  it('round-trips bytes including NUL and non-ASCII', () => {
    const bytes = new Uint8Array([0x00, 0xff, 0x42, 0x80, 0xc3, 0xa9]);
    const enc = base64Encode(bytes);
    expect(base64DecodeBytes(enc)).toEqual(bytes);
    // valid UTF-8 round-trips through the text entry
    expect(base64Decode(base64Encode('مرحبا 🌍'))).toBe('مرحبا 🌍');
  });

  it('emits url-safe base64 on request', () => {
    // 0xFB 0xFF produces + and / in standard base64
    const bytes = new Uint8Array([0xfb, 0xff, 0xbf]);
    const std = base64Encode(bytes);
    const url = base64Encode(bytes, { urlSafe: true });
    expect(url).not.toMatch(/[+/]/);
    expect(std).toMatch(/[+/]/);
    expect(base64DecodeBytes(url, { urlSafe: true })).toEqual(bytes);
  });

  it('round-trips multi-chunk inputs (>32 KiB) without mid-stream padding', () => {
    for (const len of [32_769, 100_000]) {
      const payload = new Uint8Array(len).fill(0x41);
      const encoded = base64Encode(payload);
      expect(encoded.slice(0, -2)).not.toContain('=');
      expect(base64DecodeBytes(encoded)).toEqual(payload);
    }
  });

  it('rejects malformed input with typed MALFORMED_INPUT', () => {
    expectCode(() => base64Decode('aGVsbG8*'), 'MALFORMED_INPUT');
    expectCode(() => base64Decode('abcde'), 'MALFORMED_INPUT'); // length%4 === 1
    expectCode(() => base64Decode('!!!!'), 'MALFORMED_INPUT');
    expectCode(() => base64Decode('aGVsbG8=extra'), 'MALFORMED_INPUT');
  });

  it('rejects invalid UTF-8 rather than replacing it', () => {
    // 0xC3 0x28 is not valid UTF-8
    const bad = base64Encode(new Uint8Array([0xc3, 0x28]));
    expectCode(() => base64Decode(bad), 'MALFORMED_INPUT');
  });

  it('enforces the input cap before decoding', () => {
    expectCode(
      () => base64Encode('x'.repeat(DEFAULT_MAX_BASE64_INPUT_BYTES + 1)),
      'LIMIT_EXCEEDED',
    );
    // The decode cap is on DECODED bytes; a caller tightening it sees the
    // same typed error before any decoding work beyond the strict check.
    expectCode(() => base64DecodeBytes('QUJDQUJDRA==', { maxBytes: 4 }), 'LIMIT_EXCEEDED');
    expectCode(() => base64Encode(null as never), 'INVALID_INPUT');
    expectCode(() => base64Encode('a', null as never), 'INVALID_INPUT');
    expectCode(() => base64DecodeBytes('AAAA', null as never), 'INVALID_INPUT');
    expectCode(() => base64Decode('AAAA', null as never), 'INVALID_INPUT');
    expectCode(() => base64Encode('hello', { maxBytes: 4 }), 'LIMIT_EXCEEDED');
    const encodeSpy = vi.spyOn(TextEncoder.prototype, 'encode');
    try {
      expectCode(() => base64Encode('hello', { maxBytes: 4 }), 'LIMIT_EXCEEDED');
      expect(encodeSpy).not.toHaveBeenCalled();
    } finally {
      encodeSpy.mockRestore();
    }
    expectCode(() => base64DecodeBytes('AAAA', { maxBytes: Number.NaN }), 'INVALID_INPUT');
  });
});

describe('encoding — binary/text formats', () => {
  it('round-trips binary, hex and decimal', () => {
    for (const format of ['binary', 'hex', 'decimal'] as const) {
      const enc = textToBytesFormat('Leviro', format);
      expect(bytesFormatToText(enc, format)).toBe('Leviro');
    }
  });

  it('pins the hex form (space-separated bytes)', () => {
    expect(textToBytesFormat('ABC', 'hex')).toBe('41 42 43');
    expect(bytesFormatToText('41 42 43', 'hex')).toBe('ABC');
  });

  it('rejects malformed encodings and oversized input', () => {
    expectCode(() => bytesFormatToText('41424Z', 'hex'), 'MALFORMED_INPUT');
    expectCode(() => bytesFormatToText('102', 'binary'), 'MALFORMED_INPUT');
    expectCode(
      () => textToBytesFormat('x'.repeat(DEFAULT_MAX_BYTE_FORMAT_CHARS + 1), 'binary'),
      'LIMIT_EXCEEDED',
    );
  });
});

describe('encoding — number bases', () => {
  it('converts between bases with known values (output digits uppercase)', () => {
    expect(convertNumberBase('255', 10, 16)).toBe('FF');
    expect(convertNumberBase('ff', 16, 10)).toBe('255');
    expect(convertNumberBase('1010', 2, 10)).toBe('10');
    expect(convertNumberBase('255', 10, 2)).toBe('11111111');
    // Negative numbers are NOT supported — the sign is rejected as an invalid
    // digit, typed, rather than silently dropped.
    expectCode(() => convertNumberBase('-255', 10, 16), 'MALFORMED_INPUT');
    // 0b/0o/0x prefixes only strip for their matching radix (0b10 is valid hex!)
    expect(convertNumberBase('0b10', 16, 10)).toBe('2832');
    expect(convertNumberBase('0b10', 2, 10)).toBe('2');
    expect(convertNumberBase('0xFF', 16, 10)).toBe('255');
    expectCode(() => convertNumberBase('0x10', 10, 16), 'MALFORMED_INPUT');
  });

  it('rejects bad bases, digits and digit counts', () => {
    expectCode(() => convertNumberBase('ff', 16, 1), 'INVALID_INPUT'); // radix out of [2, 36]
    expectCode(() => convertNumberBase('ff', 7, 10), 'MALFORMED_INPUT'); // 'f' is not a base-7 digit
    expectCode(() => convertNumberBase('12', 2, 10), 'MALFORMED_INPUT'); // '2' not a base-2 digit
    expectCode(() => convertNumberBase('', 10, 16), 'MALFORMED_INPUT');
    expectCode(
      () => convertNumberBase('1'.repeat(DEFAULT_MAX_DIGITS + 1), 10, 16),
      'LIMIT_EXCEEDED',
    );
    expectCode(() => convertNumberBase('10', 10, 16, null as never), 'INVALID_INPUT');
  });
});

describe('encoding — JWT (decode-only)', () => {
  const header = b64url({ alg: 'HS256', typ: 'JWT' });
  const payload = b64url({ sub: '1234567890', name: 'Abdo' });
  const token = `${header}.${payload}.sig`;

  it('decodes header and payload claims', () => {
    const decoded = decodeJwt(token);
    expect(decoded.header).toEqual({ alg: 'HS256', typ: 'JWT' });
    expect(decoded.payload).toMatchObject({ sub: '1234567890', name: 'Abdo' });
    // No exp claim → expired is null (absent), not false (present-and-future).
    expect(decoded.expired).toBe(null);
    expect(decoded.signaturePresent).toBe(true);
    expect(decoded.algorithm).toBe('HS256');
  });

  it('an empty signature segment decodes as alg-none style, flagged', () => {
    const decoded = decodeJwt(`${header}.${b64url({ sub: '1' })}.`);
    expect(decoded.signature).toBe('');
    expect(decoded.signaturePresent).toBe(false);
  });

  it('reports expiry as data, never throws on it', () => {
    const past = Math.floor(Date.now() / 1000) - 3600;
    const expiredToken = `${header}.${b64url({ exp: past })}.x`;
    const decoded = decodeJwt(expiredToken);
    expect(decoded.expired).toBe(true);
    expect((decoded.payload as { exp: number }).exp).toBe(past);
  });

  it('a future exp is not expired', () => {
    const future = Math.floor(Date.now() / 1000) + 3600;
    expect(decodeJwt(`${header}.${b64url({ exp: future })}.x`).expired).toBe(false);
  });

  it('rejects malformed tokens with typed MALFORMED_INPUT', () => {
    for (const bad of [
      '',
      'onlyone',
      'a.b',
      'a.b.c.d',
      '!!!.!!!.!!!',
      `${header}.${payload} .sig`,
      `${header} .${payload}.sig`,
      `${header}. ${payload}.sig`,
    ]) {
      expectCode(() => decodeJwt(bad), 'MALFORMED_INPUT');
    }
  });

  it('rejects non-JSON and array payloads', () => {
    expectCode(() => decodeJwt(`${header}.${b64url([1, 2])}.x`), 'MALFORMED_INPUT');
    expectCode(() => decodeJwt(`${header}.${b64url('just a string')}.x`), 'MALFORMED_INPUT');
  });

  it('a pollution-shaped payload stays plain data', () => {
    const evil = JSON.parse('{"__proto__": {"admin": true}, "role": "user"}');
    const decoded = decodeJwt(`${header}.${b64url(evil)}.x`);
    const p = decoded.payload as Record<string, unknown> & { admin?: unknown };
    expect(p['role']).toBe('user');
    expect(({} as Record<string, unknown>)['admin']).toBeUndefined(); // prototype untouched
  });
});

describe('encoding — URL', () => {
  it('encodes per encodeURIComponent by default and encodeURI with wholeUrl', () => {
    expect(urlEncode('a b&c=d')).toBe('a%20b%26c%3Dd');
    expect(urlEncode('https://x.dev/a b?q=1', { wholeUrl: true })).toBe('https://x.dev/a%20b?q=1');
    expect(urlDecode('a%20b%26c%3Dd')).toBe('a b&c=d');
  });

  it('round-trips unicode', () => {
    const s = 'مرحبا 🌍 a/b';
    expect(urlDecode(urlEncode(s))).toBe(s);
  });

  it('rejects broken percent-escapes', () => {
    expectCode(() => urlDecode('%zz'), 'MALFORMED_INPUT');
    expectCode(() => urlDecode('%'), 'MALFORMED_INPUT');
    expectCode(() => decodeQueryParams('a=%FF'), 'MALFORMED_INPUT');
    expectCode(() => urlEncode('a', null as never), 'INVALID_INPUT');
    expectCode(() => urlDecode('a', null as never), 'INVALID_INPUT');
  });

  it('query params: encode values are escaped, decode keeps duplicates', () => {
    const q = encodeQueryParams({ q: 'a b&c', n: 3, flag: true });
    expect(q).not.toContain(' ');
    expect(q).toContain('q=a+b%26c');
    const back = decodeQueryParams(q);
    expect(back['q']).toEqual(['a b&c']);
    expect(back['n']).toEqual(['3']);
    // duplicates survive as arrays
    expect(decodeQueryParams('a=1&a=2&b=3')['a']).toEqual(['1', '2']);
  });

  it('query decode tolerates leading ? and empty segments', () => {
    expect(decodeQueryParams('?a=1')).toEqual({ a: ['1'] });
    expect(decodeQueryParams('')).toEqual({});
    expect(decodeQueryParams('a=1&&b=2')).toEqual({ a: ['1'], b: ['2'] });
  });

  it('a __proto__ key in a query never reaches Object.prototype', () => {
    const out = decodeQueryParams('__proto__=polluted&a=1');
    // Key held in a variable: the literal would trip noProto, and the point
    // of the test is that this exact key is handled as data, not as a crash.
    const protoKey = '__proto__';
    expect(Object.hasOwn(out, protoKey)).toBe(true);
    expect(out[protoKey]).toEqual(['polluted']);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });
});
