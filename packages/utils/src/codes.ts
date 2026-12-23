/**
 * `/codes` — QR-adjacent payload builders and the Code 128 barcode encoder.
 * Pure: no dependencies beyond `@leviro/toolkit-core`. Actual QR *rendering*
 * lives in `/qr` (optional `qrcode` peer).
 */
export {
  type Code128SvgOptions,
  code128ToSvg,
  encodeCode128B,
  moduleCount,
} from './codes/code128.js';
export { buildVCard, type VCardFields } from './codes/vcard.js';
export { type WifiEncryption, type WifiQrOptions, wifiQrPayload } from './codes/wifi.js';
