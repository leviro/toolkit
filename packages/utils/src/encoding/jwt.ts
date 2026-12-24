/**
 * JWT decode (base64url decode, claim
 * extraction, expired/valid exp check). DECODE-ONLY, and the name and types
 * say so: **this never verifies a signature.** Anyone can produce a token
 * this module decodes happily; a decoded token is an untrusted claim list.
 *
 * The package's strict base64url decode (no `escape`/`unescape` shim);
 * malformed tokens are typed `MALFORMED_INPUT`; expiry is
 * reported as data (`expired: true`), never thrown on — an expired token is
 * still a well-formed token.
 */

import { ToolkitError } from '@leviro/toolkit-core';
import { base64DecodeBytes } from './base64.js';

/** Decode a JWT segment as UTF-8 JSON, strictly. */
function decodeSegment(part: string, label: 'header' | 'payload'): Record<string, unknown> {
  let bytes: Uint8Array;
  try {
    bytes = base64DecodeBytes(part, { urlSafe: true });
  } catch (cause) {
    throw new ToolkitError(
      'MALFORMED_INPUT',
      `decodeJwt: ${label} segment is not valid base64url.`,
      {
        cause,
        details: { segment: label },
      },
    );
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (cause) {
    throw new ToolkitError('MALFORMED_INPUT', `decodeJwt: ${label} segment is not valid UTF-8.`, {
      cause,
      details: { segment: label },
    });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    throw new ToolkitError('MALFORMED_INPUT', `decodeJwt: ${label} segment is not valid JSON.`, {
      cause,
      details: { segment: label },
    });
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ToolkitError('MALFORMED_INPUT', `decodeJwt: ${label} segment is not a JSON object.`);
  }
  return parsed as Record<string, unknown>;
}

function numClaim(payload: Record<string, unknown>, key: string): number | null {
  const v = payload[key];
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && /^\d+$/.test(v)) {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export interface DecodedJwt {
  /** JWT header claims (`alg`, `typ`, `kid`, …). Untrusted. */
  header: Record<string, unknown>;
  /** JWT payload claims. Untrusted — never signature-verified. */
  payload: Record<string, unknown>;
  /** The raw signature segment, exactly as it appeared. Empty for `alg: none`. */
  signature: string;
  /** Whether the token carries a non-empty signature segment. */
  signaturePresent: boolean;
  /** `header.alg` when it is a string, else `'JWT'`. */
  algorithm: string;
  /** `exp` claim in seconds since the epoch, when present and numeric. */
  expiresAt?: number;
  /** `iat` claim in seconds since the epoch, when present and numeric. */
  issuedAt?: number;
  /** `nbf` claim in seconds since the epoch, when present and numeric. */
  notBefore?: number;
  /** True when `exp` is set and already in the past. Null when no `exp`. */
  expired: boolean | null;
  /**
   * Always `false`. Presence of this field is the API's standing warning:
   * decoding is not verification, and nothing in this package checks the
   * signature, the algorithm allowlist, or anything else about authenticity.
   */
  verified: false;
}

/**
 * Decode a JWT (header.payload.signature) WITHOUT verifying anything.
 *
 * Accepts `alg: none` tokens (they decode; `signaturePresent` is false).
 * Expired tokens decode with `expired: true` — they do not throw. Malformed
 * structure or encoding throws `MALFORMED_INPUT`.
 */
export function decodeJwt(token: string): DecodedJwt {
  if (typeof token !== 'string') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `decodeJwt: expected a string token, got ${token === null ? 'null' : typeof token}.`,
    );
  }
  const v = token.trim();
  if (/\s/.test(v)) {
    throw new ToolkitError(
      'MALFORMED_INPUT',
      'decodeJwt: token segments must not contain whitespace.',
    );
  }
  const parts = v.split('.');
  if (parts.length !== 3) {
    throw new ToolkitError(
      'MALFORMED_INPUT',
      `decodeJwt: expected 3 dot-separated segments, got ${String(parts.length)}.`,
    );
  }
  const [rawHeader, rawPayload, signature] = parts as [string, string, string];
  const header = decodeSegment(rawHeader, 'header');
  const payload = decodeSegment(rawPayload, 'payload');

  const expiresAt = numClaim(payload, 'exp');
  const issuedAt = numClaim(payload, 'iat');
  const notBefore = numClaim(payload, 'nbf');

  return {
    header,
    payload,
    signature,
    signaturePresent: signature.length > 0,
    algorithm: typeof header['alg'] === 'string' ? (header['alg'] as string) : 'JWT',
    ...(expiresAt !== null ? { expiresAt } : {}),
    ...(issuedAt !== null ? { issuedAt } : {}),
    ...(notBefore !== null ? { notBefore } : {}),
    expired: expiresAt === null ? null : expiresAt * 1000 < Date.now(),
    verified: false,
  };
}
