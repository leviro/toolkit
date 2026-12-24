/**
 * SEO meta-tag builder.
 *
 * Tag layout and keyword extraction: comment banners,
 * primary/OG/Twitter tag order, and stop-word keyword extraction
 * (> 2 chars, deduped, capped at 10) over `description + siteName`.
 *
 * LOAD-BEARING SECURITY RULE: interpolating fields RAW into the HTML means a
 * page title of `"><script>alert(1)</script>` becomes live script when the
 * snippet is pasted into a page. Every value
 * interpolated into this output is HTML-ESCAPED here — attributes with
 * `& < > " '` and title text. Tests pin the escaping per field.
 */
import { ToolkitError } from '@leviro/toolkit-core';
import {
  enforceOutputChars,
  enforceTextChars,
  type LimitsInput,
  requireOptionsObject,
  requireString,
  resolveTextLimits,
} from './limits.js';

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
 * attribute (same set as markdown.ts's escapeHtml). */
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

function escapedHtmlLength(s: string): number {
  let len = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '&' || ch === "'") len += 5;
    else if (ch === '<' || ch === '>') len += 4;
    else if (ch === '"') len += 6;
    else len += 1;
  }
  return len;
}

const SEO_BOILERPLATE_BASE_LEN = [
  `<!-- Primary Meta Tags -->`,
  `<title></title>`,
  `<meta name="title" content="">`,
  `<meta name="description" content="">`,
  `<meta name="keywords" content="">`,
  `<meta name="author" content="">`,
  `<!-- Open Graph / Facebook -->`,
  `<meta property="og:type" content="website">`,
  `<meta property="og:url" content="">`,
  `<meta property="og:title" content="">`,
  `<meta property="og:description" content="">`,
  `<meta property="og:image" content="">`,
  `<!-- Twitter -->`,
  `<meta property="twitter:card" content="summary_large_image">`,
  `<meta property="twitter:url" content="">`,
  `<meta property="twitter:title" content="">`,
  `<meta property="twitter:description" content="">`,
  `<meta property="twitter:image" content="">`,
].join('\n').length;

const TWITTER_CREATOR_OVERHEAD = `\n<meta name="twitter:creator" content="">`.length;

/**
 * Build an HTML `<head>` snippet: `<title>`, primary meta tags, Open Graph
 * tags and Twitter Card tags. Every interpolated value is HTML-escaped.
 */
export function buildSeoMetaTags(data: SeoMetaInput, options?: SeoMetaOptions): string {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new ToolkitError('INVALID_INPUT', 'buildSeoMetaTags requires a data object.', {
      details: { type: typeof data },
    });
  }
  requireOptionsObject(options, 'buildSeoMetaTags');
  for (const field of FIELDS) requireString(data[field], field);
  const limits = resolveTextLimits(options?.limits);
  for (const field of FIELDS) enforceTextChars(data[field] as string, limits, `seo ${field}`);

  const hasTwitter = data.twitterHandle.length > 0;
  const fixedLen = SEO_BOILERPLATE_BASE_LEN + (hasTwitter ? TWITTER_CREATOR_OVERHEAD : 0);
  enforceOutputChars(fixedLen, limits, 'buildSeoMetaTags output');

  const preKeywordsLen =
    fixedLen +
    escapedHtmlLength(data.pageTitle) * 4 +
    escapedHtmlLength(data.description) * 3 +
    escapedHtmlLength(data.url) * 2 +
    escapedHtmlLength(data.imageUrl) * 2 +
    escapedHtmlLength(data.author) +
    (hasTwitter ? escapedHtmlLength(data.twitterHandle) : 0);
  enforceOutputChars(preKeywordsLen, limits, 'buildSeoMetaTags output');

  const keywords = extractKeywords(`${data.description} ${data.siteName}`);
  const totalLen = preKeywordsLen + escapedHtmlLength(keywords);
  enforceOutputChars(totalLen, limits, 'buildSeoMetaTags output');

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
