/**
 * Machine-readable tool descriptors for `@leviro/toolkit-utils`.
 *
 * Optional, static metadata (core's `ToolDescriptor`) so a catalog — a docs
 * generator, a CLI index, or a capability registry — is produced from
 * the source of truth instead of copied lists. Tree-shaken out unless
 * imported.
 *
 * `pure: true` = runs identically everywhere with no adapters. The `/qr`
 * and `/prayer-times` subpaths are `pure: false` with their engine named —
 * they need the optional `qrcode` / `adhan` peers.
 */
import type { ToolDescriptor } from '@leviro/toolkit-core';

const PACKAGE = '@leviro/toolkit-utils';
const VERSION = '0.2.2';

const ALL_RUNTIMES: ToolDescriptor['runtimes'] = ['browser', 'node', 'worker', 'edge'];

function objSchema(
  properties: Record<string, unknown> = {},
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    type: 'object',
    properties,
    ...extra,
  };
}

function descriptor(id: string, extra: Partial<ToolDescriptor> = {}): ToolDescriptor {
  return {
    id,
    package: PACKAGE,
    version: VERSION,
    runtimes: ALL_RUNTIMES,
    pure: true,
    inputSchema: objSchema(),
    ...extra,
  };
}

export const UTILS_TOOL_DESCRIPTORS: readonly ToolDescriptor[] = [
  // /crypto
  descriptor('utils.crypto.generatePassword', {
    defaultLimits: { maxLength: 1024 },
    inputSchema: objSchema({
      length: { type: 'integer', minimum: 4, maximum: 1024 },
      uppercase: { type: 'boolean', default: true },
      lowercase: { type: 'boolean', default: true },
      digits: { type: 'boolean', default: true },
      symbols: { type: 'boolean', default: false },
      excludeAmbiguous: { type: 'boolean', default: false },
    }),
  }),
  descriptor('utils.crypto.generateSecret', {
    defaultLimits: { maxBytes: 1024 },
    inputSchema: objSchema({
      bytes: { type: 'integer', minimum: 1, maximum: 1024, default: 32 },
      encoding: { type: 'string', enum: ['hex', 'base64', 'base64url'], default: 'hex' },
    }),
  }),
  descriptor('utils.crypto.generateUuid', {
    defaultLimits: { maxCount: 500 },
    inputSchema: objSchema({
      count: { type: 'integer', minimum: 1, maximum: 500, default: 1 },
      uppercase: { type: 'boolean', default: false },
      hyphens: { type: 'boolean', default: true },
    }),
  }),
  descriptor('utils.crypto.randomInt', {
    defaultLimits: { maxCount: 1000, maxSpan: 2 ** 32 },
    inputSchema: objSchema({
      count: { type: 'integer', minimum: 1, maximum: 1000, default: 1 },
      unique: { type: 'boolean', default: false },
    }),
  }),
  descriptor('utils.crypto.hash', {
    defaultLimits: { maxBytes: 10 * 1024 * 1024 },
    inputSchema: objSchema({
      maxBytes: { type: 'integer', minimum: 0, default: 10 * 1024 * 1024 },
    }),
  }),
  // /encoding
  descriptor('utils.encoding.base64', {
    defaultLimits: { maxBytes: 32 * 1024 * 1024 },
    inputSchema: objSchema({
      urlSafe: { type: 'boolean', default: false },
      maxBytes: { type: 'integer', minimum: 0, default: 32 * 1024 * 1024 },
    }),
  }),
  descriptor('utils.encoding.binaryText', {
    defaultLimits: { maxChars: 1_000_000 },
    inputSchema: objSchema({
      format: { type: 'string', enum: ['binary', 'hex', 'decimal'] },
      maxChars: { type: 'integer', minimum: 1, default: 1_000_000 },
    }),
  }),
  descriptor('utils.encoding.numberBase', {
    defaultLimits: { maxDigits: 4096 },
    inputSchema: objSchema({
      fromBase: { type: 'integer', minimum: 2, maximum: 36 },
      toBase: { type: 'integer', minimum: 2, maximum: 36 },
      maxDigits: { type: 'integer', minimum: 1, default: 4096 },
    }),
  }),
  descriptor('utils.encoding.jwtDecode', {
    inputSchema: objSchema(
      {},
      {
        $comment: 'Decode-only: inspects header/payload without verifying signatures.',
      },
    ),
  }),
  descriptor('utils.encoding.url', {
    inputSchema: objSchema({
      component: { type: 'boolean', default: true },
    }),
  }),
  // /codes
  descriptor('utils.codes.code128', {
    inputSchema: objSchema({
      barWidth: { type: 'number', exclusiveMinimum: 0 },
      height: { type: 'number', exclusiveMinimum: 0 },
      quietZone: { type: 'number', minimum: 0 },
      includeText: { type: 'boolean', default: true },
    }),
  }),
  descriptor('utils.codes.vcard', {
    inputSchema: objSchema({
      firstName: { type: 'string' },
      lastName: { type: 'string' },
      fullName: { type: 'string' },
      organization: { type: 'string' },
      title: { type: 'string' },
      phone: { type: 'string' },
      email: { type: 'string' },
      url: { type: 'string' },
    }),
  }),
  descriptor('utils.codes.wifiQr', {
    inputSchema: objSchema(
      {
        ssid: { type: 'string', minLength: 1 },
        password: { type: 'string' },
        encryption: { type: 'string', enum: ['WPA', 'WEP', 'nopass'], default: 'WPA' },
        hidden: { type: 'boolean', default: false },
      },
      { required: ['ssid'] },
    ),
  }),
  // /qr (peer: qrcode)
  descriptor('utils.qr.generate', {
    runtimes: ALL_RUNTIMES,
    pure: false,
    defaultLimits: { maxPayloadBytes: 2953 },
    inputSchema: objSchema(
      {
        ecc: { type: 'string', enum: ['L', 'M', 'Q', 'H'], default: 'M' },
        margin: { type: 'integer', minimum: 0 },
        width: { type: 'integer', minimum: 1 },
      },
      {
        $comment:
          'Optional peer dependency "qrcode" (^1.5.4) is loaded lazily via @leviro/toolkit-utils/qr; absent peer throws ENGINE_MISSING.',
      },
    ),
  }),
  // /dates
  descriptor('utils.dates.age', {
    inputSchema: objSchema(),
  }),
  descriptor('utils.dates.duration', {
    inputSchema: objSchema(),
  }),
  descriptor('utils.dates.timestamp', {
    inputSchema: objSchema({
      unit: { type: 'string', enum: ['seconds', 'milliseconds', 'auto'], default: 'auto' },
    }),
  }),
  descriptor('utils.dates.timezone', {
    inputSchema: objSchema({
      timeZone: { type: 'string' },
    }),
  }),
  descriptor('utils.dates.hijri', {
    inputSchema: objSchema(),
  }),
  descriptor('utils.dates.cronNextRun', {
    defaultLimits: { searchCapMinutes: 2_103_840 },
    inputSchema: objSchema({
      searchCapMinutes: { type: 'integer', minimum: 1, default: 2_103_840 },
    }),
  }),
  // /calculators
  descriptor('utils.calculators.unit', {
    inputSchema: objSchema({
      precision: { type: 'integer', minimum: 0, maximum: 12 },
    }),
  }),
  descriptor('utils.calculators.bmi', {
    inputSchema: objSchema({
      unit: { type: 'string', enum: ['metric', 'imperial'], default: 'metric' },
    }),
  }),
  descriptor('utils.calculators.tdee', {
    inputSchema: objSchema({
      activity: {
        type: 'string',
        enum: ['sedentary', 'light', 'moderate', 'active', 'very_active'],
      },
    }),
  }),
  descriptor('utils.calculators.vat', {
    inputSchema: objSchema({
      inclusive: { type: 'boolean', default: false },
      precision: { type: 'integer', minimum: 0, maximum: 6, default: 2 },
    }),
  }),
  descriptor('utils.calculators.tip', {
    inputSchema: objSchema(),
  }),
  descriptor('utils.calculators.discount', {
    inputSchema: objSchema(),
  }),
  descriptor('utils.calculators.percentage', {
    inputSchema: objSchema(),
  }),
  descriptor('utils.calculators.savings', {
    inputSchema: objSchema(),
  }),
  descriptor('utils.calculators.gpa', {
    defaultLimits: { maxCourses: 100 },
    inputSchema: objSchema({
      scale: { type: 'string', enum: ['4.0', '5.0'], default: '4.0' },
      precision: { type: 'integer', minimum: 0, maximum: 6, default: 2 },
    }),
  }),
  descriptor('utils.calculators.zakat', {
    inputSchema: objSchema({
      nisabBasis: { type: 'string', enum: ['gold', 'silver'], default: 'gold' },
      goldPricePerGram: { type: 'number', exclusiveMinimum: 0 },
      silverPricePerGram: { type: 'number', exclusiveMinimum: 0 },
    }),
  }),
  descriptor('utils.calculators.expression', {
    defaultLimits: { maxLength: 300, maxDepth: 256 },
    inputSchema: objSchema({
      maxLength: { type: 'integer', minimum: 1, default: 300 },
      maxDepth: { type: 'integer', minimum: 1, default: 256 },
    }),
  }),
  // /color
  descriptor('utils.color.convert', {
    inputSchema: objSchema(),
  }),
  descriptor('utils.color.contrast', {
    inputSchema: objSchema(),
  }),
  descriptor('utils.color.palette', {
    inputSchema: objSchema(),
  }),
  // /prayer-times (peer: adhan)
  descriptor('utils.prayerTimes.calculate', {
    pure: false,
    inputSchema: objSchema(
      {
        latitude: { type: 'number', minimum: -90, maximum: 90 },
        longitude: { type: 'number', minimum: -180, maximum: 180 },
        method: {
          type: 'string',
          enum: [
            'UmmAlQura',
            'MuslimWorldLeague',
            'Egyptian',
            'Karachi',
            'NorthAmerica',
            'Dubai',
            'Qatar',
            'Kuwait',
            'MoonsightingCommittee',
            'Singapore',
            'Turkey',
            'Tehran',
          ],
          default: 'UmmAlQura',
        },
        madhab: { type: 'string', enum: ['Shafi', 'Hanafi'], default: 'Shafi' },
      },
      {
        required: ['latitude', 'longitude'],
        $comment:
          'Optional peer dependency "adhan" (^4.4.4) is loaded lazily via @leviro/toolkit-utils/prayer-times; absent peer throws ENGINE_MISSING.',
      },
    ),
  }),
] as const;

export const manifest = UTILS_TOOL_DESCRIPTORS;

export default UTILS_TOOL_DESCRIPTORS;
