/**
 * Image ⇄ data-URI conversion (Toolbay tool #55, `ImageBase64.tsx`).
 *
 * The Toolbay component leaned on `FileReader.readAsDataURL` and the
 * browser's `atob`; the toolkit does the same job over the shared binary
 * contract with typed failures: MIME comes from core's `sniffFormat` (the
 * extension the file claims is not trusted), sizes are capped in BOTH
 * directions before anything is allocated, and a malformed data URI is a
 * typed error rather than `undefined` from a loose regex.
 */
import { type BinaryInput, sniffFormat, ToolkitError, toUint8Array } from '@leviro/toolkit-core';
import { DEFAULT_MAX_INPUT_BYTES, resolvePositiveInt } from './limits.js';

export interface ImageToDataUriOptions {
  /** Input size cap (default 25 MB). */
  maxBytes?: number;
  signal?: AbortSignal;
}

export interface DataUriToBytesOptions {
  /** Cap on the decoded byte count (default 25 MB). */
  maxBytes?: number;
  /** Cap on the URI string length (default derived from `maxBytes`). */
  maxUriLength?: number;
  /**
   * When given, the URI's declared MIME must match it exactly; a mismatch is
   * `UNSUPPORTED_FORMAT`. Off by default because `sniffFormat` cannot see
   * every image type (SVG, for one) — the caller who knows the expected type
   * asks for the check explicitly.
   */
  expectedMime?: string;
}

export interface DataUriDecodeResult {
  bytes: Uint8Array;
  /** MIME declared by the data URI (validated as `image/*`). */
  mime: string;
}

const IMAGE_MIME_RE = /^image\/[a-z0-9.+-]+$/i;
// Base64 alphabet plus optional trailing padding, and nothing else: no
// whitespace, no URL-safe variants, no stray '=' mid-string.
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * Encode image bytes as a `data:image/…;base64,` URI.
 *
 * The MIME is sniffed from the magic bytes, not trusted from a filename or
 * content-type. Unknown or non-image bytes are `UNSUPPORTED_FORMAT`.
 */
export async function imageToDataUri(
  input: BinaryInput,
  options?: ImageToDataUriOptions,
): Promise<string> {
  const maxBytes = resolvePositiveInt(options?.maxBytes, DEFAULT_MAX_INPUT_BYTES, 'maxBytes');
  const bytes = await toUint8Array(input, { maxBytes, signal: options?.signal });
  const detection = sniffFormat(bytes);
  if (detection === null || !detection.mime.startsWith('image/')) {
    throw new ToolkitError(
      'UNSUPPORTED_FORMAT',
      'Input is not a recognised image format; cannot build a data URI.',
      detection ? { details: { sniffed: detection.mime } } : undefined,
    );
  }
  // Chunked: spreading a multi-hundred-KB array into fromCharCode blows the
  // argument-count limit long before the byte cap does.
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return `data:${detection.mime};base64,${btoa(binary)}`;
}

/**
 * Decode a `data:image/…;base64,…` URI back to bytes.
 *
 * Strict on purpose: the `data:` prefix, the `;base64,` marker, an `image/*`
 * MIME, and a well-formed base64 payload (standard alphabet, correct padding,
 * length a multiple of 4) are all required. Anything else is
 * `MALFORMED_INPUT`; an oversized payload is `LIMIT_EXCEEDED` — checked
 * against the URI length BEFORE decoding, so a 2 GB string never reaches
 * `atob`.
 */
export function dataUriToBytes(uri: string, options?: DataUriToBytesOptions): DataUriDecodeResult {
  if (typeof uri !== 'string') {
    throw new ToolkitError('INVALID_INPUT', `Expected a data-URI string, got ${typeof uri}.`);
  }
  const trimmed = uri.trim();
  const maxBytes = resolvePositiveInt(options?.maxBytes, DEFAULT_MAX_INPUT_BYTES, 'maxBytes');
  // base64 inflates by 4/3; +64 covers the prefix without measuring it twice.
  const defaultUriCap = Math.ceil((maxBytes * 4) / 3) + 64;
  const maxUriLength = resolvePositiveInt(options?.maxUriLength, defaultUriCap, 'maxUriLength');
  if (trimmed.length > maxUriLength) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `Data URI of ${String(trimmed.length)} characters exceeds the limit of ${String(maxUriLength)}.`,
      { details: { length: trimmed.length, maxUriLength } },
    );
  }
  if (!trimmed.startsWith('data:')) {
    throw new ToolkitError('MALFORMED_INPUT', 'Input does not start with the "data:" scheme.');
  }
  const marker = ';base64,';
  const markerAt = trimmed.indexOf(marker);
  if (markerAt < 'data:'.length) {
    throw new ToolkitError(
      'MALFORMED_INPUT',
      'Data URI is missing the ";base64," marker (plain or URL-safe base64 URIs are not accepted).',
    );
  }
  const mime = trimmed.slice('data:'.length, markerAt);
  if (!IMAGE_MIME_RE.test(mime)) {
    throw new ToolkitError('MALFORMED_INPUT', `Data URI declares an invalid MIME type "${mime}".`, {
      details: { mime },
    });
  }
  if (options?.expectedMime !== undefined && mime !== options.expectedMime) {
    throw new ToolkitError(
      'UNSUPPORTED_FORMAT',
      `Data URI declares "${mime}" but "${options.expectedMime}" was expected.`,
      { details: { mime, expectedMime: options.expectedMime } },
    );
  }
  const payload = trimmed.slice(markerAt + marker.length);
  if (payload.length === 0 || payload.length % 4 !== 0 || !BASE64_RE.test(payload)) {
    throw new ToolkitError('MALFORMED_INPUT', 'Data URI payload is not well-formed base64.');
  }
  // BASE64_RE already rejects '=' anywhere but the end (max two) and the
  // %4 check rejects dangling padding; what remains is spec-conformant.
  const binary = atob(payload);
  if (binary.length > maxBytes) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `Decoded image of ${String(binary.length)} bytes exceeds the limit of ${String(maxBytes)}.`,
      { details: { size: binary.length, maxBytes } },
    );
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return { bytes, mime };
}
