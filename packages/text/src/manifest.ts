/**
 * Tool descriptors — the machine-readable catalog.
 *
 * Static metadata only: importing `@leviro/toolkit-text/manifest` costs
 * nothing at runtime beyond this array and pulls in no optional peer engines.
 * Descriptors cover every operation the package exports so catalogs, docs
 * generators, and registries can read directly from the source of truth.
 * `id`s are stable across versions.
 *
 * `/markdown` (`markdownToHtml`) and `/html-to-markdown` (`htmlToMarkdown`)
 * are `pure: false` because they require optional peer dependencies
 * (`marked` and `turndown`) loaded lazily at call time.
 */
import type { ToolDescriptor } from '@leviro/toolkit-core';

const PKG = '@leviro/toolkit-text';
const VERSION = '0.4.0';
const RUNTIMES: ToolDescriptor['runtimes'] = ['browser', 'node', 'worker'];

const DEFAULT_LIMITS = {
  maxInputChars: 5_000_000,
  maxOutputChars: 25_000_000,
  maxLines: 200_000,
  maxLinesPerSide: 2_000,
};

const LIMITS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    maxInputChars: { type: 'integer', minimum: 1 },
    maxOutputChars: { type: 'integer', minimum: 1 },
    maxLines: { type: 'integer', minimum: 1 },
    maxLinesPerSide: { type: 'integer', minimum: 1 },
  },
};

function simpleInputSchema(comment?: string): Record<string, unknown> {
  return {
    type: 'object',
    ...(comment ? { $comment: comment } : {}),
    properties: {
      limits: LIMITS_SCHEMA,
    },
  };
}

function legacyInputSchema(extraProps: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      maxChars: { type: 'integer', minimum: 1 },
      limits: LIMITS_SCHEMA,
      ...extraProps,
    },
  };
}

function descriptor(
  id: string,
  extra?: Partial<ToolDescriptor>,
): ToolDescriptor<typeof DEFAULT_LIMITS> {
  return {
    id,
    package: PKG,
    version: VERSION,
    runtimes: RUNTIMES,
    pure: true,
    defaultLimits: DEFAULT_LIMITS,
    inputSchema: simpleInputSchema(),
    ...extra,
  };
}

const PEER_SCHEMA = (
  engine: string,
  subpath: string,
  properties: Record<string, unknown>,
): Record<string, unknown> => ({
  type: 'object',
  $comment: `Optional peer dependency "${engine}" (MIT) must be installed by the consumer; loaded lazily via the "${subpath}" subpath.`,
  properties: {
    ...properties,
    limits: LIMITS_SCHEMA,
  },
});

export const textDescriptors: ToolDescriptor<typeof DEFAULT_LIMITS>[] = [
  // --- 0.1.0 operations ---
  descriptor('text.markdownToWhatsapp', {
    inputSchema: {
      type: 'object',
      properties: {
        md: { type: 'string' },
        rowLabel: { type: 'function', description: 'optional locale-neutral row heading' },
        columnLabel: {
          type: 'function',
          description: 'optional fallback heading for extra columns in card tables',
        },
        mode: { type: 'string', enum: ['default', 'chat'], default: 'default' },
        tableStyle: { type: 'string', enum: ['blocks', 'cards'] },
        horizontalRule: { type: 'string', default: '──────────' },
        cardPrefix: { type: 'string', default: '📋 ' },
        emptyCell: { type: 'string', default: '—' },
        maxChars: { type: 'integer', minimum: 1 },
        limits: LIMITS_SCHEMA,
      },
      required: ['md'],
    },
  }),
  descriptor('text.removeTashkeel', {
    inputSchema: legacyInputSchema({
      tatweel: { type: 'boolean', default: false, description: 'Also strip tatweel/kashida' },
    }),
  }),
  descriptor('text.normalizeArabic', { inputSchema: legacyInputSchema() }),
  descriptor('text.normalizeDigits', { inputSchema: legacyInputSchema() }),
  descriptor('text.normalizeForMatching', { inputSchema: legacyInputSchema() }),
  descriptor('text.tokenize', { inputSchema: legacyInputSchema() }),
  descriptor('text.detectScript', { inputSchema: legacyInputSchema() }),
  descriptor('text.arabicLetterRatio', { inputSchema: legacyInputSchema() }),
  descriptor('text.countTextStats', {
    inputSchema: legacyInputSchema({
      readingWpm: { type: 'number', minimum: 1, default: 200 },
    }),
  }),
  descriptor('text.decodeUnicodeEscapes', {
    inputSchema: legacyInputSchema({
      jsEscapes: {
        type: 'boolean',
        default: false,
        description: 'Also decode JS/JSON escapes (\\xXX, \\n, \\t, \\r, \\/, \\", \\\', \\\\)',
      },
    }),
  }),
  descriptor('text.countUnicodeEscapes', { inputSchema: legacyInputSchema() }),
  descriptor('text.hasUnicodeEscapes', { inputSchema: legacyInputSchema() }),
  descriptor('text.decodeHtmlEntities', { inputSchema: legacyInputSchema() }),
  descriptor('text.repairMojibake', { inputSchema: legacyInputSchema() }),
  descriptor('text.decodeText', { inputSchema: legacyInputSchema() }),
  descriptor('text.detectCharset', { inputSchema: legacyInputSchema() }),
  descriptor('text.decodeBuffer', {
    inputSchema: {
      type: 'object',
      properties: {
        maxBytes: { type: 'integer', minimum: 1 },
        limits: LIMITS_SCHEMA,
      },
    },
  }),
  descriptor('text.stripHtml', { inputSchema: legacyInputSchema() }),
  // --- 0.2.0 operations (root entry) ---
  descriptor('text.convertCase', {
    inputSchema: {
      type: 'object',
      properties: {
        limits: LIMITS_SCHEMA,
      },
    },
  }),
  descriptor('text.transformLines', {
    inputSchema: {
      type: 'object',
      properties: {
        trim: { type: 'boolean', default: false },
        dedupe: { type: 'boolean', default: false },
        removeEmpty: { type: 'boolean', default: false },
        sort: { type: 'string', enum: ['none', 'asc', 'desc', 'len', 'reverse'], default: 'none' },
        case: { type: 'string', enum: ['none', 'lower', 'upper'], default: 'none' },
        prefix: { type: 'string' },
        suffix: { type: 'string' },
        limits: LIMITS_SCHEMA,
      },
    },
  }),
  descriptor('text.francoToArabic', {
    inputSchema: simpleInputSchema(),
  }),
  descriptor('text.arabicToFranco', {
    inputSchema: simpleInputSchema(),
  }),
  descriptor('text.diffLines', {
    defaultLimits: { ...DEFAULT_LIMITS, maxLinesPerSide: 2_000 },
    inputSchema: {
      type: 'object',
      properties: {
        limits: LIMITS_SCHEMA,
      },
    },
  }),
  descriptor('text.slugify', {
    inputSchema: {
      type: 'object',
      properties: {
        separator: { type: 'string', default: '-' },
        lowercase: { type: 'boolean', default: true },
        preserveArabic: { type: 'boolean', default: true },
        limits: LIMITS_SCHEMA,
      },
    },
  }),
  descriptor('text.formatSql', {
    inputSchema: {
      type: 'object',
      properties: {
        indent: { type: 'integer', minimum: 0, maximum: 10, default: 2 },
        upper: { type: 'boolean', default: true },
        limits: LIMITS_SCHEMA,
      },
    },
  }),
  descriptor('text.minifySql', {
    inputSchema: simpleInputSchema(),
  }),
  descriptor('text.minifyCss', {
    inputSchema: simpleInputSchema(),
  }),
  descriptor('text.beautifyCss', {
    inputSchema: {
      type: 'object',
      properties: {
        indent: { type: 'integer', minimum: 0, maximum: 10, default: 2 },
        limits: LIMITS_SCHEMA,
      },
    },
  }),
  descriptor('text.morseEncode', {
    inputSchema: simpleInputSchema(),
  }),
  descriptor('text.morseDecode', {
    inputSchema: simpleInputSchema(),
  }),
  descriptor('text.buildSeoMetaTags', {
    inputSchema: {
      type: 'object',
      properties: {
        limits: LIMITS_SCHEMA,
      },
    },
  }),
  descriptor('text.findReplace', {
    inputSchema: {
      type: 'object',
      $comment: 'Literal find/replace ONLY — no regex mode (user regexes are a ReDoS vector).',
      properties: {
        find: { type: 'string' },
        replace: { type: 'string' },
        caseSensitive: { type: 'boolean', default: true },
        wholeWord: { type: 'boolean', default: false },
        limits: LIMITS_SCHEMA,
      },
    },
  }),
  descriptor('text.fancyText', {
    inputSchema: simpleInputSchema(),
  }),
  // --- subpath operations ---
  descriptor('text.escapeHtml', {
    inputSchema: simpleInputSchema(
      'Exported from @leviro/toolkit-text/markdown (pure helper; does not require marked).',
    ),
  }),
  descriptor('text.markdownToHtml', {
    pure: false,
    inputSchema: PEER_SCHEMA('marked', '@leviro/toolkit-text/markdown', {
      allowRawHtml: { type: 'boolean', default: false },
      sanitize: { type: 'function' },
      gfm: { type: 'boolean', default: true },
      breaks: { type: 'boolean', default: false },
    }),
  }),
  descriptor('text.htmlToMarkdown', {
    pure: false,
    inputSchema: PEER_SCHEMA('turndown', '@leviro/toolkit-text/html-to-markdown', {
      domParser: { type: 'object' },
      headingStyle: { type: 'string', enum: ['atx', 'setext'], default: 'atx' },
      bulletListMarker: { type: 'string', enum: ['-', '*', '+'], default: '-' },
      codeBlockStyle: { type: 'string', enum: ['fenced', 'indented'], default: 'fenced' },
    }),
  }),
];

export const manifest = textDescriptors;

export default textDescriptors;
