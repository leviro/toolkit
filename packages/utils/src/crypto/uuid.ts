/**
 * UUID v4 generator: count cap of 500, uppercase / braces / no-dash format
 * toggles, 122-bit entropy per the shared constant. Typed validation, and a
 * `crypto.getRandomValues` fallback for hosts where `crypto.randomUUID` is
 * missing (it is not in every worker/edge runtime).
 */

import { ToolkitError } from '@leviro/toolkit-core';
import { assertOptionsObject } from '../options.js';
import { UUID_V4_ENTROPY_BITS } from './entropy.js';
import { getCrypto } from './random.js';

export const MAX_UUID_COUNT = 500;

export interface UuidFormatOptions {
  /** Uppercase hex letters. Default false. */
  uppercase?: boolean;
  /** Wrap in `{…}`. Default false. */
  braces?: boolean;
  /** Strip the dashes. Default false. */
  noDashes?: boolean;
}

/**
 * No silent clamp
 * (`Math.max(1, Math.min(500, Number(count) || 1))`): a caller who asks for
 * 5000 UUIDs gets a typed INVALID_INPUT, not a quietly smaller list. A bulk
 * API that shrinks its own answer is how rate limits get missed.
 */
function resolveCount(count: number): number {
  if (!Number.isInteger(count) || count < 1 || count > MAX_UUID_COUNT) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `generateUuids: count must be an integer in [1, ${String(MAX_UUID_COUNT)}], got ${String(count)}.`,
    );
  }
  return count;
}

/** RFC 4122 v4 from 16 CSPRNG bytes, with version/variant bits forced. */
function uuidV4FromBytes(b: Uint8Array): string {
  // v4: top nibble of byte 6 is 0100; variant: top two bits of byte 8 are 10.
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x40;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  let hex = '';
  for (let i = 0; i < 16; i++) hex += (b[i] ?? 0).toString(16).padStart(2, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function rawUuid(): string {
  const c = getCrypto();
  if (typeof c.randomUUID === 'function') return c.randomUUID();
  const b = new Uint8Array(16);
  c.getRandomValues(b);
  return uuidV4FromBytes(b);
}

function format(id: string, opts: UuidFormatOptions): string {
  let value = id;
  if (opts.noDashes) value = value.replace(/-/g, '');
  if (opts.uppercase) value = value.toUpperCase();
  if (opts.braces) value = `{${value}}`;
  return value;
}

/** A single formatted UUID v4 string. */
export function generateUuid(options: UuidFormatOptions = {}): string {
  assertOptionsObject(options, 'generateUuid');
  return format(rawUuid(), options);
}

/**
 * `count` UUID v4 strings.
 * Each carries exactly ${UUID_V4_ENTROPY_BITS} bits of entropy — 122, not 128.
 */
export function generateUuids(options: UuidFormatOptions & { count?: number } = {}): string[] {
  assertOptionsObject(options, 'generateUuids');
  const count = resolveCount(options.count ?? 1);
  const out: string[] = [];
  for (let i = 0; i < count; i++) out.push(format(rawUuid(), options));
  return out;
}

export { UUID_V4_ENTROPY_BITS };
