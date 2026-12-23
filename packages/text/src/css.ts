/**
 * CSS minifier and beautifier.
 *
 * Both functions are faithful ports of Toolbay's `CssMinifier.tsx`
 * (see PROVENANCE.md): the same regex chain for minify, the same character
 * walk for beautify, byte-identical output on ordinary CSS.
 *
 * KNOWN EDGE CASES (inherited — the component is regex-based and says so):
 * - Strings are NOT string-aware: a `content: "a;b"`, a `content: "/*"` or a
 *   data-URI containing `;}` is treated as CSS and mangled (comment strip can
 *   eat a `/*` inside a string; `;}` removal can eat inside one; `calc(a;b)`
 *   is not a thing but `calc(...)` whitespace squeezing is intended).
 * - Unterminated `/*` comments are kept (the lazy comment regex needs a
 *   closing star-slash).
 * - Beautify does not understand at-rule payloads either; it indents by
 *   braces and breaks at semicolons, which is what the component does.
 * These are documented, not fixed: fixing them means a real CSS parser, and
 * changing the output here would silently change every minified stylesheet
 * produced by callers that ported the component.
 *
 * Toolkit additions: input/output budgets (`LIMIT_EXCEEDED`) and typed
 * errors. Beautify's trailing-whitespace trim was rewritten from
 * `result.replace(/\s+$/, '')`-per-character (quadratic on large stylesheets)
 * to an incremental chunk pop — output is identical, cost is linear.
 */
import { ToolkitError } from '@leviro/toolkit-core';
import { enforceTextChars, type LimitsInput, requireString, resolveTextLimits } from './limits.js';

export interface CssOptions {
  limits?: LimitsInput;
}

/**
 * Minify CSS: strip comments, collapse whitespace, tighten around `: ; { } ,`.
 */
export function minifyCss(css: string, options?: CssOptions): string {
  requireString(css, 'css');
  const limits = resolveTextLimits(options?.limits);
  enforceTextChars(css, limits, 'minifyCss input');
  const out = css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([:;{},])\s*/g, '$1')
    .replace(/;}/g, '}')
    .trim();
  if (out.length > limits.maxOutputChars) {
    throw new ToolkitError('LIMIT_EXCEEDED', 'minifyCss output exceeds the output limit.', {
      details: { chars: out.length, maxOutputChars: limits.maxOutputChars },
    });
  }
  return out;
}

/**
 * Beautify CSS: two-space indent per brace level, one declaration per line,
 * blank line between top-level blocks (component behaviour, verbatim).
 */
export function beautifyCss(css: string, options?: CssOptions): string {
  requireString(css, 'css');
  const limits = resolveTextLimits(options?.limits);
  enforceTextChars(css, limits, 'beautifyCss input');

  // Incremental equivalent of the component's `result.replace(/\s+$/, '')`
  // (which rescanned the whole accumulated string at every brace/semicolon —
  // quadratic). Chunks make the trailing trim amortised O(1) per character
  // with identical output.
  const chunks: string[] = [];
  const pushChar = (c: string) => {
    chunks.push(c);
  };
  const trimTrailing = () => {
    while (chunks.length > 0) {
      const last = chunks[chunks.length - 1] as string;
      const trimmed = last.replace(/\s+$/, '');
      if (trimmed === '') chunks.pop();
      else {
        chunks[chunks.length - 1] = trimmed;
        break;
      }
    }
  };
  let indent = 0;
  const t = (n: number): string => '  '.repeat(n);

  const compact = css.replace(/\s+/g, ' ').trim();
  for (let i = 0; i < compact.length; i++) {
    const c = compact[i] as string;
    if (c === '{') {
      trimTrailing();
      chunks.push(' {\n', t(indent + 1));
      indent++;
    } else if (c === '}') {
      indent = Math.max(0, indent - 1);
      trimTrailing();
      chunks.push(`\n${t(indent)}}\n${indent === 0 ? '\n' : t(indent)}`);
    } else if (c === ';') {
      chunks.push(';\n', t(indent));
    } else {
      pushChar(c);
    }
  }

  const out = chunks.join('').trim();
  if (out.length > limits.maxOutputChars) {
    throw new ToolkitError('LIMIT_EXCEEDED', 'beautifyCss output exceeds the output limit.', {
      details: { chars: out.length, maxOutputChars: limits.maxOutputChars },
    });
  }
  return out;
}
