/**
 * `/qr` — QR symbol generation via the OPTIONAL peer `qrcode@^1.5.4` (MIT).
 *
 * Importing this subpath costs almost nothing on its own; `qrcode` is loaded
 * lazily and only when a function is called. Without the peer installed,
 * every call fails with a typed `ENGINE_MISSING` — never a crash, never a
 * silent fallback.
 */
export {
  MAX_QR_PAYLOAD_BYTES,
  QR_ECC_LEVELS,
  type QrDataUrlOptions,
  type QrEcc,
  type QrOutcome,
  type QrSvgOptions,
  qrDataUrl,
  qrMatrix,
  qrSvg,
  weakerEcc,
} from './qr/generate.js';
