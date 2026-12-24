/**
 * `/crypto` — generators and hashes. Known-answer vectors for MD5/SHA (the
 * RFC/test-vector values, not "whatever the code produced"), charset and
 * length contracts for the generators, typed error codes, and the adversarial
 * cases the task list demands: oversized inputs typed before allocation, and
 * prototype-pollution-shaped inputs that must not resolve to Object.prototype
 * members.
 */

import { isToolkitError } from '@leviro/toolkit-core';
import { describe, expect, it, vi } from 'vitest';
import {
  ENTROPY_BANDS,
  encodedEntropyBits,
  entropyBand,
  formatEntropyBits,
  UUID_V4_ENTROPY_BITS,
  uniformPickEntropyBits,
} from '../src/crypto/entropy.js';
import { DEFAULT_MAX_HASH_BYTES, hashAll, hashText, shaHex } from '../src/crypto/hash.js';
import { md5Bytes } from '../src/crypto/md5.js';
import {
  AMBIGUOUS,
  DIGITS,
  generatePassword,
  LOWERCASE,
  MAX_PASSWORD_LENGTH,
  SYMBOLS,
  UPPERCASE,
} from '../src/crypto/password.js';
import { randomBytes, randomIndex, secureInt } from '../src/crypto/random.js';
import { MAX_RANDOM_COUNT, randomInt } from '../src/crypto/random-int.js';
import { generateSecret, MAX_SECRET_BYTES } from '../src/crypto/secret.js';
import { generateUuid, generateUuids, MAX_UUID_COUNT } from '../src/crypto/uuid.js';
import { base64DecodeBytes } from '../src/encoding/base64.js';

const ALL_CHARSET = UPPERCASE + LOWERCASE + DIGITS + SYMBOLS;

describe('crypto — md5 pure-TS implementation', () => {
  it('matches the classic MD5 test vectors', () => {
    expect(md5Bytes(new TextEncoder().encode(''))).toBe('d41d8cd98f00b204e9800998ecf8427e');
    expect(md5Bytes(new TextEncoder().encode('abc'))).toBe('900150983cd24fb0d6963f7d28e17f72');
    expect(md5Bytes(new TextEncoder().encode('message digest'))).toBe(
      'f96b697d7cb7938d525a2f31aaf161d0',
    );
    expect(md5Bytes(new TextEncoder().encode('The quick brown fox jumps over the lazy dog'))).toBe(
      '9e107d9d372bb6826bd81d3542a419d6',
    );
  });

  it('is stable across repeated calls and block sizes', () => {
    // MD5 pads to 64-byte blocks; inputs straddling the 55/56/64-byte padding
    // rule must be self-consistent (a padding bug shows up as instability).
    for (const len of [55, 56, 63, 64, 65]) {
      const bytes = new TextEncoder().encode('a'.repeat(len));
      const a = md5Bytes(bytes);
      const b = md5Bytes(bytes);
      expect(a).toBe(b);
      expect(a).toMatch(/^[0-9a-f]{32}$/);
    }
  });

  it('handles bytes that are not valid UTF-8 text', () => {
    const bytes = new Uint8Array([0x00, 0xff, 0x7f, 0x80]);
    expect(md5Bytes(bytes)).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe('crypto — hashText / hashAll / shaHex', () => {
  it('matches known SHA vectors', async () => {
    expect(await hashText('abc', 'SHA-1')).toBe('a9993e364706816aba3e25717850c26c9cd0d89d');
    expect(await hashText('abc', 'SHA-256')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(await hashText('abc', 'SHA-384')).toBe(
      'cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7',
    );
    expect(await hashText('abc', 'SHA-512')).toBe(
      'ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f',
    );
    expect(await shaHex('SHA-256', 'abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('hashAll covers every algorithm at once', async () => {
    const all = await hashAll('abc');
    expect(Object.keys(all).sort()).toEqual(['MD5', 'SHA-1', 'SHA-256', 'SHA-384', 'SHA-512']);
    expect(all['MD5']).toBe('900150983cd24fb0d6963f7d28e17f72');
    expect(all['SHA-1']).toMatch(/^a9993e36/);
  });

  it('accepts bytes as well as strings', async () => {
    const a = await hashText('abc', 'MD5');
    const b = await hashText(new TextEncoder().encode('abc'), 'MD5');
    expect(a).toBe(b);
  });

  it('rejects unknown algorithms with a typed error', async () => {
    const err = await hashText('abc', 'nope' as never).catch((e: unknown) => e);
    expect(isToolkitError(err)).toBe(true);
    if (isToolkitError(err)) expect(err.code).toBe('INVALID_INPUT');
  });

  it('enforces the byte limit BEFORE hashing (oversized typed error)', async () => {
    const huge = 'x'.repeat(DEFAULT_MAX_HASH_BYTES + 1);
    const encodeSpy = vi.spyOn(TextEncoder.prototype, 'encode');
    try {
      const err = await hashText(huge, 'MD5', { maxBytes: 1024 }).catch((e: unknown) => e);
      expect(isToolkitError(err)).toBe(true);
      if (isToolkitError(err)) expect(err.code).toBe('LIMIT_EXCEEDED');
      expect(encodeSpy).not.toHaveBeenCalled();
    } finally {
      encodeSpy.mockRestore();
    }
  });

  it('rejects prototype-pollution-shaped algorithm names', async () => {
    for (const poison of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      const err = await hashText('abc', poison as never).catch((e: unknown) => e);
      expect(isToolkitError(err)).toBe(true);
      if (isToolkitError(err)) expect(err.code).toBe('INVALID_INPUT');
    }
  });

  it('rejects non-string/non-Uint8Array hash input with typed INVALID_INPUT', async () => {
    const err = await hashText(null as never, 'MD5').catch((e: unknown) => e);
    expect(isToolkitError(err)).toBe(true);
    if (isToolkitError(err)) expect(err.code).toBe('INVALID_INPUT');
  });

  it('rejects null options on hash helpers with typed INVALID_INPUT', async () => {
    for (const run of [
      () => hashText('abc', 'MD5', null as never),
      () => hashAll('abc', null as never),
      () => shaHex('SHA-256', 'abc', null as never),
    ]) {
      const err = await run().catch((e: unknown) => e);
      expect(isToolkitError(err)).toBe(true);
      if (isToolkitError(err)) expect(err.code).toBe('INVALID_INPUT');
    }
  });
});

describe('crypto — generatePassword', () => {
  it('defaults to 16 chars from the full charset', () => {
    const r = generatePassword();
    expect(r.length).toBe(16);
    expect(r.password).toHaveLength(16);
    expect(r.alphabetSize).toBe(ALL_CHARSET.length); // 75
    for (const ch of r.password) expect(ALL_CHARSET).toContain(ch);
    expect(r.entropyBand).toBe('strong');
  });

  it('respects charset toggles and the ambiguous exclusion', () => {
    const r = generatePassword({
      useUppercase: false,
      useLowercase: true,
      useNumbers: false,
      useSymbols: false,
    });
    expect(r.alphabetSize).toBe(LOWERCASE.length);
    for (const ch of r.password) expect(LOWERCASE).toContain(ch);

    const noAmb = generatePassword({ excludeAmbiguous: true });
    // The full charset is 88 (26+26+10+26); minus the six ambiguous
    // characters → 82. Computed from the constants, not hand-counted.
    const expectedNoAmb = [...ALL_CHARSET].filter((c) => !AMBIGUOUS.includes(c)).length;
    expect(noAmb.alphabetSize).toBe(expectedNoAmb);
    for (const ch of noAmb.password) expect(AMBIGUOUS).not.toContain(ch);
  });

  it('reports entropy as length * log2(alphabet) (exact, not floored)', () => {
    const r = generatePassword({ length: 20 });
    expect(r.entropyBits).toBeCloseTo(20 * Math.log2(ALL_CHARSET.length), 10);
    // the FLOORING lives in formatEntropyBits, for display
    expect(formatEntropyBits(r.entropyBits)).toBe(Math.floor(20 * Math.log2(ALL_CHARSET.length)));
  });

  it('produces valid passwords across many draws (charset never drifts)', () => {
    for (let i = 0; i < 50; i++) {
      const r = generatePassword({ length: 8 });
      expect(r.password).toMatch(
        new RegExp(`^[${ALL_CHARSET.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}]{8}$`),
      );
    }
  });

  it('enforces the length bounds with typed errors', () => {
    for (const bad of [3, 0, -1, MAX_PASSWORD_LENGTH + 1, 1.5, Number.NaN]) {
      const err = (() => {
        try {
          generatePassword({ length: bad });
          return null;
        } catch (e) {
          return e;
        }
      })();
      expect(isToolkitError(err)).toBe(true);
      if (isToolkitError(err)) expect(err.code).toBe('INVALID_INPUT');
    }
    expect(generatePassword({ length: 4 }).password).toHaveLength(4);
    expect(generatePassword({ length: MAX_PASSWORD_LENGTH }).password).toHaveLength(
      MAX_PASSWORD_LENGTH,
    );
  });

  it('rejects an all-charsets-off request instead of looping', () => {
    const err = (() => {
      try {
        generatePassword({
          useUppercase: false,
          useLowercase: false,
          useNumbers: false,
          useSymbols: false,
        });
        return null;
      } catch (e) {
        return e;
      }
    })();
    expect(isToolkitError(err)).toBe(true);
    if (isToolkitError(err)) expect(err.code).toBe('INVALID_INPUT');
  });

  it('ignores unknown option keys rather than treating them as charsets (pollution-safe)', () => {
    const poisoned = JSON.parse('{"__proto__": {"useSymbols": true}, "length": 12}');
    const r = generatePassword(poisoned);
    expect(r.length).toBe(12);
    for (const ch of r.password) expect(ALL_CHARSET).toContain(ch);
    const err = (() => {
      try {
        return generatePassword(null as never);
      } catch (e) {
        return e;
      }
    })();
    expect(isToolkitError(err)).toBe(true);
    if (isToolkitError(err)) expect(err.code).toBe('INVALID_INPUT');
  });
});

describe('crypto — generateSecret', () => {
  it('defaults to 32 bytes, hex-encoded', () => {
    const r = generateSecret();
    expect(r.bytes).toBe(32);
    expect(r.encoding).toBe('hex');
    expect(r.value).toMatch(/^[0-9a-f]{64}$/);
    expect(r.entropyBits).toBe(256);
    expect(r.entropyBand).toBe('excellent');
  });

  it('supports base64 and base64url encodings', async () => {
    const b64 = generateSecret({ bytes: 16, encoding: 'base64' });
    expect(b64.value).toMatch(/^[A-Za-z0-9+/]+=*$/);
    const b64u = generateSecret({ bytes: 16, encoding: 'base64url' });
    expect(b64u.value).not.toContain('+');
    expect(b64u.value).not.toContain('/');

    const { bytesToBase64 } = await import('../src/crypto/secret.js');
    for (const len of [32_769, 100_000]) {
      const payload = new Uint8Array(len).fill(0x41);
      const encoded = bytesToBase64(payload);
      expect(encoded.slice(0, -2)).not.toContain('=');
      expect(base64DecodeBytes(encoded)).toEqual(payload);
    }
  });

  it('rejects out-of-range byte counts and encodings', () => {
    for (const bad of [0, -5, MAX_SECRET_BYTES + 1, 2.5]) {
      const err = (() => {
        try {
          generateSecret({ bytes: bad });
          return null;
        } catch (e) {
          return e;
        }
      })();
      expect(isToolkitError(err)).toBe(true);
      if (isToolkitError(err)) expect(err.code).toBe('INVALID_INPUT');
    }
    const err = (() => {
      try {
        generateSecret({ encoding: 'base16' as never });
        return null;
      } catch (e) {
        return e;
      }
    })();
    expect(isToolkitError(err)).toBe(true);

    const nullErr = (() => {
      try {
        generateSecret(null as never);
        return null;
      } catch (e) {
        return e;
      }
    })();
    expect(isToolkitError(nullErr)).toBe(true);
    if (isToolkitError(nullErr)) expect(nullErr.code).toBe('INVALID_INPUT');
  });
});

describe('crypto — UUID', () => {
  it('generates RFC-4122-shaped v4 UUIDs', () => {
    const id = generateUuid();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('applies formatting options', () => {
    const upper = generateUuid({ uppercase: true });
    expect(upper).toBe(upper.toUpperCase());
    expect(upper).toMatch(/^[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}$/);
    const braced = generateUuid({ braces: true });
    expect(braced).toMatch(/^\{[0-9a-f-]{36}\}$/);
    const bare = generateUuid({ noDashes: true });
    expect(bare).toMatch(/^[0-9a-f]{32}$/);
  });

  it('bulk mode bounds the count with a typed error and keeps values distinct', () => {
    // No silent clamp: asking for too many is
    // INVALID_INPUT, not a quietly smaller list.
    const err = (() => {
      try {
        generateUuids({ count: MAX_UUID_COUNT + 100 });
        return null;
      } catch (e) {
        return e;
      }
    })();
    expect(isToolkitError(err)).toBe(true);
    if (isToolkitError(err)) expect(err.code).toBe('INVALID_INPUT');
    const many = generateUuids({ count: MAX_UUID_COUNT });
    expect(many).toHaveLength(MAX_UUID_COUNT);
    expect(new Set(many).size).toBeGreaterThan(MAX_UUID_COUNT - 2);
    const few = generateUuids({ count: 5 });
    expect(few).toHaveLength(5);
    expect(new Set(few).size).toBe(5);
  });

  it('reports the honest 122-bit entropy', () => {
    expect(UUID_V4_ENTROPY_BITS).toBe(122);
    for (const run of [() => generateUuid(null as never), () => generateUuids(null as never)]) {
      const err = (() => {
        try {
          run();
          return null;
        } catch (e) {
          return e;
        }
      })();
      expect(isToolkitError(err)).toBe(true);
      if (isToolkitError(err)) expect(err.code).toBe('INVALID_INPUT');
    }
  });
});

describe('crypto — randomInt / secureInt / randomIndex / randomBytes', () => {
  it('stays inside the inclusive range across many draws', () => {
    for (let i = 0; i < 500; i++) {
      const v = randomInt(1, 6);
      expect(Number.isInteger(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(1);
      expect(v).toBeLessThanOrEqual(6);
    }
  });

  it('count: 1 returns a bare number; count > 1 returns an array', () => {
    expect(typeof randomInt(0, 10)).toBe('number');
    expect(typeof randomInt(1, 10, { unique: true })).toBe('number');
    expect(typeof randomInt(1, 10, { count: 1, unique: true })).toBe('number');
    const arr = randomInt(0, 10, { count: 7 });
    expect(Array.isArray(arr)).toBe(true);
    expect(arr).toHaveLength(7);
  });

  it('unique mode draws distinct values, and a too-tight span is LIMIT_EXCEEDED', () => {
    const uniq = randomInt(1, 100, { count: 20, unique: true });
    expect(new Set(uniq as number[]).size).toBe(20);
    const err = (() => {
      try {
        return randomInt(1, 3, { count: 5, unique: true });
      } catch (e) {
        return e;
      }
    })();
    expect(isToolkitError(err)).toBe(true);
    if (isToolkitError(err)) expect(err.code).toBe('LIMIT_EXCEEDED');
  });

  it('rejects bad bounds and counts with typed INVALID_INPUT', () => {
    const cases: Array<() => unknown> = [
      () => randomInt(10, 1),
      () => randomInt(1.5, 10),
      () => randomInt(Number.NaN, 10),
      () => randomInt(1, Number.MAX_SAFE_INTEGER + 10),
      () => randomInt(1, 10, { count: 0 }),
      () => randomInt(1, 10, { count: MAX_RANDOM_COUNT + 1 }),
      () => randomInt(1, 10, { count: 2.5 }),
      () => randomInt(1, 10, null as never),
    ];
    for (const run of cases) {
      const err = (() => {
        try {
          run();
          return null;
        } catch (e) {
          return e;
        }
      })();
      expect(isToolkitError(err)).toBe(true);
      if (isToolkitError(err)) expect(err.code).toBe('INVALID_INPUT');
    }
  });

  it('secureInt covers the full uint32 range without modulo bias blowups', () => {
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < 200; i++) {
      const v = secureInt(0, 0xffffffff);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(0xffffffff);
      min = Math.min(min, v);
      max = Math.max(max, v);
    }
    expect(max - min).toBeGreaterThan(0x7fffffff); // spans most of the range
  });

  it('randomIndex is uniform-ish and never out of bounds', () => {
    const counts = new Array<number>(4).fill(0);
    for (let i = 0; i < 4000; i++) {
      const idx = randomIndex(4);
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(idx).toBeLessThan(4);
      counts[idx] = (counts[idx] ?? 0) + 1;
    }
    for (const c of counts) expect(c).toBeGreaterThan(600); // no starvation
  });

  it('randomBytes returns the requested length', () => {
    expect(randomBytes(16)).toHaveLength(16);
    expect(randomBytes(0)).toHaveLength(0);
    // Above Web Crypto's 64 KiB per-call quota must still succeed via chunking
    expect(randomBytes(70_000)).toHaveLength(70_000);
  });
});

describe('crypto — entropy math', () => {
  it('uniform picks are picks * log2(alphabet)', () => {
    expect(uniformPickEntropyBits(16, 75)).toBeCloseTo(99.66, 1);
    expect(uniformPickEntropyBits(0, 75)).toBe(0);
    expect(uniformPickEntropyBits(16, 1)).toBe(0);
  });

  it('encoded entropy is the min of source bits and char bits', () => {
    expect(encodedEntropyBits(64, 16, 32)).toBe(256); // hex of 32 bytes
    expect(encodedEntropyBits(8, 16, 32)).toBe(32); // char-limited
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const err = (() => {
        try {
          encodedEntropyBits(8, 16, bad);
          return null;
        } catch (e) {
          return e;
        }
      })();
      expect(isToolkitError(err)).toBe(true);
      if (isToolkitError(err)) expect(err.code).toBe('INVALID_INPUT');
    }
  });

  it('bands match the NIST-adjacent thresholds', () => {
    expect(ENTROPY_BANDS.map((b) => b.band)).toEqual(['excellent', 'strong', 'fair', 'weak']);
    expect(entropyBand(0)).toBe('weak');
    expect(entropyBand(59)).toBe('weak');
    expect(entropyBand(60)).toBe('fair');
    expect(entropyBand(79)).toBe('fair');
    expect(entropyBand(80)).toBe('strong');
    expect(entropyBand(111)).toBe('strong');
    expect(entropyBand(112)).toBe('excellent');
    expect(entropyBand(256)).toBe('excellent');
  });

  it('formatEntropyBits rounds down for display honesty', () => {
    expect(formatEntropyBits(99.66)).toBe(99);
    expect(formatEntropyBits(121.9)).toBe(121);
  });
});
