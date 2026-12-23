/**
 * @leviro/toolkit-utils — zero-UI utilities toolkit.
 *
 * CSPRNG password/secret/UUID/random-int generators, MD5+SHA hashes,
 * base64/URL/JWT/binary/number-base encoders, WiFi-QR/vCard/Code-128
 * payloads, date/timestamp/age/timezone/Hijri/cron helpers, calculators
 * (unit, BMI, TDEE, VAT, tip, discount, percentage, GPA, savings, zakat)
 * and colour conversion/palettes. Pure functions, Browser + Node.
 *
 * The root entry re-exports every PURE subpath. Two capabilities need an
 * OPTIONAL peer and live in their own entries so nothing else pays for
 * them (and so a missing engine is a typed `ENGINE_MISSING`, never an
 * import-time crash):
 *
 * - `@leviro/toolkit-utils/qr` — QR rendering via `qrcode`.
 * - `@leviro/toolkit-utils/prayer-times` — prayer times via `adhan`.
 * - `@leviro/toolkit-utils/manifest` — machine-readable descriptors.
 */
export type { BinaryInput } from '@leviro/toolkit-core';
export { isToolkitError, ToolkitError } from '@leviro/toolkit-core';
export * from './calculators.js';
export * from './codes.js';
export * from './color.js';
export * from './crypto.js';
export * from './dates.js';
export * from './encoding.js';
