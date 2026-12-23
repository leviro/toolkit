/**
 * Tool descriptors — the machine-readable catalog (PD-07).
 *
 * Static metadata only: importing `@leviro/toolkit-text/manifest` costs
 * nothing at runtime beyond this array. Descriptors describe every operation
 * the package exports, so a catalog (Levix's capability registry, a docs
 * generator, a CLI index) is produced from source of truth instead of copied
 * lists. `id`s are stable across versions.
 *
 * The `/markdown` and `/html-to-markdown` descriptors note their optional
 * peer engine in `inputSchema.$comment` — those are the only operations whose
 * runtime needs an engine the consumer must install.
 */
import type { ToolDescriptor } from '@leviro/toolkit-core';

const PKG = '@leviro/toolkit-text';
const VERSION = '0.2.0';
const RUNTIMES: ToolDescriptor['runtimes'] = ['browser', 'node', 'worker'];

const DEFAULT_LIMITS = {
  maxInputChars: 5_000_000,
  maxOutputChars: 25_000_000,
  maxLines: 200_000,
  maxLinesPerSide: 2_000,
};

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
    ...extra,
  };
}

const PEER_NOTE = (engine: string, subpath: string): Record<string, unknown> => ({
  $comment: `Optional peer dependency "${engine}" (MIT) must be installed by the consumer; loaded lazily via the "${subpath}" subpath.`,
});

export const textDescriptors: ToolDescriptor<typeof DEFAULT_LIMITS>[] = [
  // --- 0.1.0 operations ---
  descriptor('text.markdownToWhatsapp', {
    inputSchema: {
      type: 'object',
      properties: {
        md: { type: 'string' },
        rowLabel: { type: 'function', description: 'optional locale-neutral row heading' },
      },
      required: ['md'],
    },
  }),
  descriptor('text.removeTashkeel'),
  descriptor('text.normalizeArabic'),
  descriptor('text.normalizeDigits'),
  descriptor('text.normalizeForMatching'),
  descriptor('text.tokenize'),
  descriptor('text.detectScript'),
  descriptor('text.arabicLetterRatio'),
  descriptor('text.countTextStats'),
  descriptor('text.decodeUnicodeEscapes'),
  descriptor('text.countUnicodeEscapes'),
  descriptor('text.hasUnicodeEscapes'),
  // --- 0.2.0 operations (root entry) ---
  descriptor('text.convertCase'),
  descriptor('text.transformLines'),
  descriptor('text.francoToArabic'),
  descriptor('text.arabicToFranco'),
  descriptor('text.diffLines', {
    defaultLimits: { ...DEFAULT_LIMITS, maxLinesPerSide: 2_000 },
  }),
  descriptor('text.slugify'),
  descriptor('text.formatSql'),
  descriptor('text.minifySql'),
  descriptor('text.minifyCss'),
  descriptor('text.beautifyCss'),
  descriptor('text.morseEncode'),
  descriptor('text.morseDecode'),
  descriptor('text.buildSeoMetaTags'),
  descriptor('text.findReplace', {
    inputSchema: {
      $comment:
        'Literal find/replace ONLY — no regex mode (DECISIONS.md G1-1: user regexes are a ReDoS vector).',
    },
  }),
  descriptor('text.fancyText'),
  // --- subpath operations (peer engines) ---
  descriptor('text.markdownToHtml', {
    inputSchema: PEER_NOTE('marked', '@leviro/toolkit-text/markdown'),
  }),
  descriptor('text.htmlToMarkdown', {
    inputSchema: PEER_NOTE('turndown', '@leviro/toolkit-text/html-to-markdown'),
  }),
];

export default textDescriptors;
