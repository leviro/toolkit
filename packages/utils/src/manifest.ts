/**
 * Machine-readable tool descriptors for `@leviro/toolkit-utils`.
 *
 * Optional, static metadata (core's `ToolDescriptor`) so a catalog — a docs
 * generator, a CLI index, Levix v6's capability registry — is produced from
 * the source of truth instead of copied lists. Tree-shaken out unless
 * imported.
 *
 * `pure: true` = runs identically everywhere with no adapters. The `/qr`
 * and `/prayer-times` subpaths are `pure: false` with their engine named —
 * they need the optional `qrcode` / `adhan` peers.
 */
import type { ToolDescriptor } from '@leviro/toolkit-core';

const PACKAGE = '@leviro/toolkit-utils';
const VERSION = '0.1.0';

const ALL_RUNTIMES: ToolDescriptor['runtimes'] = ['browser', 'node', 'worker', 'edge'];

function descriptor(id: string, extra: Partial<ToolDescriptor> = {}): ToolDescriptor {
  return {
    id,
    package: PACKAGE,
    version: VERSION,
    runtimes: ALL_RUNTIMES,
    pure: true,
    ...extra,
  };
}

export const UTILS_TOOL_DESCRIPTORS: readonly ToolDescriptor[] = [
  // /crypto
  descriptor('utils.crypto.generatePassword', { defaultLimits: { maxLength: 1024 } }),
  descriptor('utils.crypto.generateSecret', { defaultLimits: { maxBytes: 1024 } }),
  descriptor('utils.crypto.generateUuid', { defaultLimits: { maxCount: 500 } }),
  descriptor('utils.crypto.randomInt', { defaultLimits: { maxCount: 1000, maxSpan: 2 ** 32 } }),
  descriptor('utils.crypto.hash', { defaultLimits: { maxBytes: 10 * 1024 * 1024 } }),
  // /encoding
  descriptor('utils.encoding.base64', { defaultLimits: { maxBytes: 32 * 1024 * 1024 } }),
  descriptor('utils.encoding.binaryText', { defaultLimits: { maxChars: 1_000_000 } }),
  descriptor('utils.encoding.numberBase', { defaultLimits: { maxDigits: 4096 } }),
  descriptor('utils.encoding.jwtDecode'),
  descriptor('utils.encoding.url'),
  // /codes
  descriptor('utils.codes.code128'),
  descriptor('utils.codes.vcard'),
  descriptor('utils.codes.wifiQr'),
  // /qr (peer: qrcode)
  descriptor('utils.qr.generate', {
    runtimes: ALL_RUNTIMES,
    pure: false,
    defaultLimits: { maxPayloadBytes: 2953 },
  }),
  // /dates
  descriptor('utils.dates.age'),
  descriptor('utils.dates.duration'),
  descriptor('utils.dates.timestamp'),
  descriptor('utils.dates.timezone'),
  descriptor('utils.dates.hijri'),
  descriptor('utils.dates.cronNextRun', { defaultLimits: { searchCapMinutes: 2_103_840 } }),
  // /calculators
  descriptor('utils.calculators.unit'),
  descriptor('utils.calculators.bmi'),
  descriptor('utils.calculators.tdee'),
  descriptor('utils.calculators.vat'),
  descriptor('utils.calculators.tip'),
  descriptor('utils.calculators.discount'),
  descriptor('utils.calculators.percentage'),
  descriptor('utils.calculators.savings'),
  descriptor('utils.calculators.gpa', { defaultLimits: { maxCourses: 100 } }),
  descriptor('utils.calculators.zakat'),
  // /color
  descriptor('utils.color.convert'),
  descriptor('utils.color.contrast'),
  descriptor('utils.color.palette'),
  // /prayer-times (peer: adhan)
  descriptor('utils.prayerTimes.calculate', { pure: false }),
] as const;
