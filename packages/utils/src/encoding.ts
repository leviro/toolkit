/**
 * `/encoding` — text and byte encodings. Pure: `TextEncoder`/`TextDecoder`,
 * `btoa`/`atob`, `URLSearchParams`. No dependencies beyond
 * `@leviro/toolkit-core`.
 */
export {
  type Base64Options,
  base64Decode,
  base64DecodeBytes,
  base64Encode,
  DEFAULT_MAX_BASE64_INPUT_BYTES,
} from './encoding/base64.js';
export {
  type ByteFormat,
  bytesFormatToText,
  DEFAULT_MAX_BYTE_FORMAT_CHARS,
  textToBytesFormat,
} from './encoding/binary-text.js';
export {
  type DecodedJwt,
  decodeJwt,
} from './encoding/jwt.js';
export {
  type ConvertNumberBaseOptions,
  convertNumberBase,
  DEFAULT_MAX_DIGITS,
} from './encoding/number-base.js';
export {
  decodeQueryParams,
  encodeQueryParams,
  type UrlEncodeOptions,
  urlDecode,
  urlEncode,
} from './encoding/url.js';
