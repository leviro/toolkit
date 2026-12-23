/**
 * MD5 — pure TypeScript, zero dependencies.
 *
 * WHY this exists at all: Toolbay hashed with `crypto-js` (archived upstream
 * — replacement mandated by PD-06 / the QUALITY-SECURITY ledger). Web Crypto
 * deliberately does not implement MD5, so the only ways to keep MD5 (a
 * legacy-compatibility hash, NOT a security primitive) without an archived
 * dependency are `@noble/hashes` or ~100 lines of arithmetic here. The plan
 * approved the hand-written implementation; this is it.
 *
 * Honest framing, repeated in the README: MD5 is collision-broken. Use it for
 * checksums and legacy interop, never for signatures or passwords.
 *
 * Implementation: RFC 1321 construction. Rounds use 32-bit `Math.imul`/`>>>`
 * arithmetic (exact, no float drift). Verified against the full RFC 1321
 * vector set plus node:crypto across every input length 0–200 (which covers
 * both padding-boundary cases, 55/56/63/64 bytes) in `test/md5.spec.ts`.
 */

/** K table: floor(abs(sin(i + 1)) * 2^32) for i = 0..63, per RFC 1321 §4.2. */
const K: number[] = new Array<number>(64);
for (let i = 0; i < 64; i++) {
  K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32);
}

/** Per-round shift amounts, RFC 1321 §3.4 (the table the spec calls "shift"). */
const S = [
  7,
  12,
  17,
  22,
  7,
  12,
  17,
  22,
  7,
  12,
  17,
  22,
  7,
  12,
  17,
  22, // round 1
  5,
  9,
  14,
  20,
  5,
  9,
  14,
  20,
  5,
  9,
  14,
  20,
  5,
  9,
  14,
  20, // round 2
  4,
  11,
  16,
  23,
  4,
  11,
  16,
  23,
  4,
  11,
  16,
  23,
  4,
  11,
  16,
  23, // round 3
  6,
  10,
  15,
  21,
  6,
  10,
  15,
  21,
  6,
  10,
  15,
  21,
  6,
  10,
  15,
  21, // round 4
];

function rotl(x: number, c: number): number {
  return ((x << c) | (x >>> (32 - c))) >>> 0;
}

/** MD5 of raw bytes → 32-char lowercase hex digest. */
export function md5Bytes(bytes: Uint8Array): string {
  // Padding: 0x80, then zeros until length ≡ 56 (mod 64), then the original
  // bit length as 64-bit little-endian. The +9 guarantees at least one 0x80
  // and enough zero room for the 8 length bytes even on the 56-byte boundary.
  const bitLen = bytes.length * 8;
  const total = ((bytes.length + 9 + 63) >> 6) << 6; // round up to a multiple of 64
  const msg = new Uint8Array(total);
  msg.set(bytes);
  msg[bytes.length] = 0x80;
  const view = new DataView(msg.buffer);
  // Bit length is 64-bit; JS numbers hold it exactly up to 2^53 bytes * 8,
  // far beyond any input this package accepts (see hash.ts byte cap).
  view.setUint32(total - 8, bitLen >>> 0, true);
  view.setUint32(total - 4, Math.floor(bitLen / 2 ** 32), true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  const M = new Uint32Array(16);
  for (let block = 0; block < total; block += 64) {
    for (let i = 0; i < 16; i++) {
      M[i] = view.getUint32(block + i * 4, true);
    }

    let A = a0;
    let B = b0;
    let C = c0;
    let D = d0;

    for (let i = 0; i < 64; i++) {
      let F: number;
      let g: number;
      if (i < 16) {
        F = (B & C) | (~B & D);
        g = i;
      } else if (i < 32) {
        F = (D & B) | (~D & C);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        F = B ^ C ^ D;
        g = (3 * i + 5) % 16;
      } else {
        F = C ^ (B | ~D);
        g = (7 * i) % 16;
      }
      F = (F + A + (K[i] as number) + (M[g] as number)) >>> 0;
      A = D;
      D = C;
      C = B;
      B = (B + rotl(F, S[i] ?? 0)) >>> 0;
    }

    a0 = (a0 + A) >>> 0;
    b0 = (b0 + B) >>> 0;
    c0 = (c0 + C) >>> 0;
    d0 = (d0 + D) >>> 0;
  }

  const out = new Uint8Array(16);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, a0, true);
  outView.setUint32(4, b0, true);
  outView.setUint32(8, c0, true);
  outView.setUint32(12, d0, true);

  let hex = '';
  for (const b of out) hex += b.toString(16).padStart(2, '0');
  return hex;
}
