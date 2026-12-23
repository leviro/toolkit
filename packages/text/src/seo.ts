/**
 * SEO meta-tag builder.
 *
 * Tag layout and keyword extraction are ported from Toolbay's
 * `SeoGenerator.tsx` (see PROVENANCE.md): the same comment banners, the same
 * primary/OG/Twitter tag order, the same stop-word keyword extraction
 * (> 2 chars, deduped, capped at 10) over `description + siteName`.
 *
 * LOAD-BEARING SECURITY FIX vs Toolbay: the component interpolated every
 * field RAW into the HTML, so a page title of `"><script>alert(1)</script>`
 * produced live script when the snippet was pasted into a page (and the
 * component was the reference implementation people copy from). Every value
 * interpolated into this output is HTML-ESCAPED here — attributes with
 * `& < > " '` and title text. Tests pin the escaping per field.
 */
import { ToolkitError } from '@leviro/toolkit-core';
import { enforceTextChars, type LimitsInput, requireString, resolveTextLimits } from './limits.js';

export interface SeoMetaInput {
  siteName: string;
  pageTitle: string;
  description: string;
  url: string;
  imageUrl: string;
  author: string;
  twitterHandle: string;
}

const FIELDS: Array<keyof SeoMetaInput> = [
  'siteName',
  'pageTitle',
  'description',
  'url',
  'imageUrl',
  'author',
  'twitterHandle',
];

/** Escape the five characters that can break out of HTML text or a quoted
 * attribute (same set as Toolbay's `packages/shared/src/markdown.ts`). */
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const STOP_WORDS = new Set([
  'a',
  'an',
  'the',
  'and',
  'or',
  'but',
  'is',
  'are',
  'was',
  'were',
  'in',
  'on',
  'at',
  'to',
  'for',
  'of',
  'with',
  'by',
]);

function extractKeywords(text: string): string {
  if (!text) return '';
  const words = text
    .toLowerCase()
    .replace(/[^\w\s]/g, '')
    .split(/\s+/);
  const keywords = words.filter((word) => word.length > 2 && !STOP_WORDS.has(word));
  return [...new Set(keywords)].slice(0, 10).join(', ');
}

export interface SeoMetaOptions {
  limits?: LimitsInput;
}

/**
 * Build an HTML `<head>` snippet: `<title>`, primary meta tags, Open Graph
 * tags and Twitter Card tags. Every interpolated value is HTML-escaped.
 */
export function buildSeoMetaTags(data: SeoMetaInput, options?: SeoMetaOptions): string {
  if (data === null || typeof data !== 'object') {
    throw new ToolkitError('INVALID_INPUT', 'buildSeoMetaTags requires a data object.', {
      details: { type: typeof data },
    });
  }
  for (const field of FIELDS) requireString(data[field], field);
  const limits = resolveTextLimits(options?.limits);
  for (const field of FIELDS) enforceTextChars(data[field] as string, limits, `seo ${field}`);

  const keywords = extractKeywords(`${data.description} ${data.siteName}`);
  const title = escapeHtml(data.pageTitle);

  return [
    `<!-- Primary Meta Tags -->`,
    `<title>${title}</title>`,
    `<meta name="title" content="${title}">`,
    `<meta name="description" content="${escapeHtml(data.description)}">`,
    `<meta name="keywords" content="${escapeHtml(keywords)}">`,
    `<meta name="author" content="${escapeHtml(data.author)}">`,
    ``,
    `<!-- Open Graph / Facebook -->`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:url" content="${escapeHtml(data.url)}">`,
    `<meta property="og:title" content="${title}">`,
    `<meta property="og:description" content="${escapeHtml(data.description)}">`,
    `<meta property="og:image" content="${escapeHtml(data.imageUrl)}">`,
    ``,
    `<!-- Twitter -->`,
    `<meta property="twitter:card" content="summary_large_image">`,
    `<meta property="twitter:url" content="${escapeHtml(data.url)}">`,
    `<meta property="twitter:title" content="${title}">`,
    `<meta property="twitter:description" content="${escapeHtml(data.description)}">`,
    `<meta property="twitter:image" content="${escapeHtml(data.imageUrl)}">`,
    data.twitterHandle
      ? `<meta name="twitter:creator" content="${escapeHtml(data.twitterHandle)}">`
      : '',
  ]
    .filter((line) => line !== '')
    .join('\n');
}
