/**
 * CSS minifier and beautifier.
 *
 * A regex chain for minify and a character walk for beautify; byte-identical
 * output on ordinary CSS.
 *
 * KNOWN EDGE CASES (regex-based, stated):
 * - Strings are NOT string-aware: a `content: "a;b"`, a `content: "/*"` or a
 *   data-URI containing `;}` is treated as CSS and mangled (comment strip can
 *   eat a `/*` inside a string; `;}` removal can eat inside one; `calc(a;b)`
 *   is not a thing but `calc(...)` whitespace squeezing is intended).
 * - Unterminated `/*` comments are kept (the lazy comment regex needs a
 *   closing star-slash).
 * - Beautify does not understand at-rule payloads either; it indents by
 *   braces and breaks at semicolons.
 * These are documented, not fixed: fixing them means a real CSS parser, and
 * changing the output here would silently change every minified stylesheet
 * produced by callers that ported the component.
 *
 * Toolkit additions: input/output budgets (`LIMIT_EXCEEDED`) and typed
 * errors. Beautify's trailing-whitespace trim was rewritten from
 * `result.replace(/\s+$/, '')`-per-character (quadratic on large stylesheets)
 * to an incremental chunk pop — output is identical, cost is linear.
 */
import {
  enforceOutputChars,
  enforceTextChars,
  type LimitsInput,
  requireOptionsObject,
  requireString,
  resolveTextLimits,
} from './limits.js';

export interface CssOptions {
  limits?: LimitsInput;
}

/**
 * Remove complete block comments — the linear replacement for the lazy
 * regex `/\/\*[\s\S]*?\*\//g`, which CodeQL flags as slow: on input like
 * `/*` + `a/*`.repeat(n) (no closing marker) the lazy quantifier scans to
 * the end from EVERY `/*` start, an O(n²) DoS on server-side use.
 *
 * Semantics are identical to the regex, including the documented edge case:
 * an unterminated comment is KEPT (the regex never matches it).
 */
function stripCssComments(css: string): string {
  if (!css.includes('/*')) return css;
  const chunks: string[] = [];
  let i = 0;
  for (;;) {
    const open = css.indexOf('/*', i);
    if (open === -1) {
      chunks.push(css.slice(i));
      break;
    }
    chunks.push(css.slice(i, open));
    const close = css.indexOf('*/', open + 2);
    if (close === -1) {
      chunks.push(css.slice(open)); // unterminated: kept, regex parity
      break;
    }
    i = close + 2;
  }
  return chunks.join('');
}

/**
 * Minify CSS: strip comments, collapse whitespace, tighten around `: ; { } ,`.
 */
export function minifyCss(css: string, options?: CssOptions): string {
  requireString(css, 'css');
  requireOptionsObject(options, 'minifyCss');
  const limits = resolveTextLimits(options?.limits);
  enforceTextChars(css, limits, 'minifyCss input');
  const out = stripCssComments(css)
    .replace(/\s+/g, ' ')
    .replace(/\s*([:;{},])\s*/g, '$1')
    .replace(/;}/g, '}')
    .trim();
  enforceOutputChars(out.length, limits, 'minifyCss output');
  return out;
}

/**
 * Beautify CSS: two-space indent per brace level, one declaration per line,
 * blank line between top-level blocks.
 */
export function beautifyCss(css: string, options?: CssOptions): string {
  requireString(css, 'css');
  requireOptionsObject(options, 'beautifyCss');
  const limits = resolveTextLimits(options?.limits);
  enforceTextChars(css, limits, 'beautifyCss input');

  // Incremental trailing-trim buffer with deferred indent materialisation so
  // repeated braces/whitespace do not allocate O(n²) spaces before trimming,
  // and output length is checked before allocating indentation.
  const chunks: string[] = [];
  let totalLen = 0;
  let lastNonWsLen = 0;
  let pendingNewlines = 0;
  let pendingIndent = 0;
  let pendingSpaces = 0;
  const pushChunk = (s: string) => {
    chunks.push(s);
    totalLen += s.length;
  };
  const clearPendingWs = () => {
    pendingNewlines = 0;
    pendingIndent = 0;
    pendingSpaces = 0;
  };
  const flushPendingWs = () => {
    if (pendingNewlines > 0) {
      pushChunk('\n'.repeat(pendingNewlines));
      pendingNewlines = 0;
    }
    if (pendingIndent > 0) {
      pushChunk('  '.repeat(pendingIndent));
      pendingIndent = 0;
    }
    if (pendingSpaces > 0) {
      pushChunk(' '.repeat(pendingSpaces));
      pendingSpaces = 0;
    }
  };
  const trimTrailing = () => {
    clearPendingWs();
    while (chunks.length > 0) {
      const last = chunks[chunks.length - 1] as string;
      const trimmed = last.trimEnd();
      totalLen -= last.length - trimmed.length;
      if (trimmed === '') chunks.pop();
      else {
        chunks[chunks.length - 1] = trimmed;
        break;
      }
    }
  };
  let indent = 0;

  const compact = css.replace(/\s+/g, ' ').trim();
  const leadingWsLen = compact.startsWith('{') || compact.startsWith('}') ? 1 : 0;
  for (let i = 0; i < compact.length; i++) {
    const c = compact[i] as string;
    if (c === '{') {
      trimTrailing();
      pushChunk(' {');
      lastNonWsLen = totalLen - leadingWsLen;
      enforceOutputChars(lastNonWsLen, limits, 'beautifyCss output');
      indent++;
      pendingNewlines = 1;
      pendingIndent = indent;
    } else if (c === '}') {
      indent = Math.max(0, indent - 1);
      trimTrailing();
      const closeLen = 1 + indent * 2 + 1;
      lastNonWsLen = totalLen + closeLen - leadingWsLen;
      enforceOutputChars(lastNonWsLen, limits, 'beautifyCss output');
      pushChunk(`\n${'  '.repeat(indent)}}`);
      pendingNewlines = indent === 0 ? 2 : 1;
      pendingIndent = indent === 0 ? 0 : indent;
    } else if (c === ';') {
      const wsLen = pendingNewlines + pendingIndent * 2 + pendingSpaces;
      lastNonWsLen = totalLen + wsLen + 1 - leadingWsLen;
      enforceOutputChars(lastNonWsLen, limits, 'beautifyCss output');
      flushPendingWs();
      pushChunk(';');
      pendingNewlines = 1;
      pendingIndent = indent;
    } else if (c === ' ') {
      pendingSpaces++;
    } else {
      const wsLen = pendingNewlines + pendingIndent * 2 + pendingSpaces;
      lastNonWsLen = totalLen + wsLen + 1 - leadingWsLen;
      enforceOutputChars(lastNonWsLen, limits, 'beautifyCss output');
      flushPendingWs();
      pushChunk(c);
    }
  }

  const out = chunks.join('').trim();
  enforceOutputChars(out.length, limits, 'beautifyCss output');
  return out;
}
