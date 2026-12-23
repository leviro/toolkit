/**
 * Markdown → HTML (subpath `/markdown`, optional peer engine `marked`).
 *
 * SAFETY MODEL, ported from Toolbay's `packages/shared/src/markdown.ts`
 * (see PROVENANCE.md): raw HTML is ESCAPED by default, so a `<script>` in the
 * source becomes inert text; link targets are scheme-checked with the same
 * `safeUrl` rules (http(s), mailto, root-relative only) so
 * `[x](javascript:…)` never becomes a live href. The markdown PARSER is
 * `marked` (MIT, optional peer) rather than Toolbay's hand-rolled renderer —
 * the escaping/scheme semantics are ported, the parsing is marked's.
 *
 * `{ allowRawHtml: true }` is permitted ONLY together with a
 * caller-provided `sanitize(html)` hook. There is deliberately NO bundled
 * sanitizer (no dompurify): the toolkit will not pick your security model
 * for you — inject DOMPurify, sanitize-html, or your own, and the hook's
 * output is what you get. Without the hook, `allowRawHtml` throws
 * `ToolkitError('INVALID_INPUT')` — fail closed, never silently.
 *
 * `marked` is loaded through a dynamic import so a consumer without the peer
 * gets a typed `ENGINE_MISSING` at call time instead of a module-load crash
 * somewhere in their bundle. That is also why this entry is `async`.
 *
 * Differences from Toolbay's hand-rolled renderer, documented honestly:
 * - marked supports the full GFM surface (tables, task lists, autolinks…);
 *   Toolbay's renderer supported a subset.
 * - Toolbay's renderer emitted `target="_blank" rel="noopener noreferrer
 *   nofollow"` on links in safe mode; this port does the same in safe mode
 *   only (allowRawHtml mode leaves attributes to your sanitizer).
 * - `#anchor` and other non-root-relative URLs are REJECTED as hrefs in safe
 *   mode (Toolbay `safeUrl` parity), rendered as plain text.
 */
import { ToolkitError } from '@leviro/toolkit-core';
import { enforceTextChars, type LimitsInput, requireString, resolveTextLimits } from './limits.js';

export interface MarkdownToHtmlOptions {
  /**
   * Emit raw HTML from the markdown source instead of escaping it.
   * REQUIRES `sanitize` — see module note. Default `false`.
   */
  allowRawHtml?: boolean;
  /** Required when `allowRawHtml` is true; the caller's sanitizer, applied to
   * the final HTML. Ignored (safe mode already escapes) otherwise. */
  sanitize?: (html: string) => string;
  /** marked GFM mode. Default `true` (Toolbay's MarkdownToHtml default). */
  gfm?: boolean;
  /** marked line-break mode. Default `false` (Toolbay toggled it in the UI). */
  breaks?: boolean;
  limits?: LimitsInput;
}

/** Escape the five characters that can break out of HTML text or a quoted
 * attribute — Toolbay `markdown.ts` `escapeHtml`, verbatim. */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Toolbay `safeUrl`, verbatim: scheme whitelist over the trimmed URL. */
function safeUrl(escapedUrl: string): string | null {
  const u = escapedUrl.trim();
  if (/^javascript:/i.test(u) || /^data:/i.test(u) || /^vbscript:/i.test(u)) return null;
  if (/^(https?:\/\/|mailto:|\/)/i.test(u)) return u;
  return null;
}

interface MarkedInstance {
  use(options: unknown): unknown;
  parse(src: string, options?: Record<string, unknown>): string | Promise<string>;
}

interface MarkedClass {
  new (options?: Record<string, unknown>): MarkedInstance;
}

/**
 * Convert Markdown to HTML. SAFE BY DEFAULT: raw HTML escaped, dangerous link
 * schemes demoted to text. See the module note for the `allowRawHtml`
 * contract and the async reason.
 */
export async function markdownToHtml(
  markdown: string,
  options?: MarkdownToHtmlOptions,
): Promise<string> {
  requireString(markdown, 'markdown');
  const allowRawHtml = options?.allowRawHtml ?? false;
  const sanitize = options?.sanitize;
  if (allowRawHtml && typeof sanitize !== 'function') {
    throw new ToolkitError(
      'INVALID_INPUT',
      'markdownToHtml: allowRawHtml requires a caller-provided sanitize(html) hook.',
      { details: { allowRawHtml: true } },
    );
  }
  const limits = resolveTextLimits(options?.limits);
  enforceTextChars(markdown, limits, 'markdownToHtml input');

  let mod: { marked?: { Marked?: MarkedClass }; Marked?: MarkedClass };
  try {
    mod = (await import('marked')) as {
      marked?: { Marked?: MarkedClass };
      Marked?: MarkedClass;
    };
  } catch (cause) {
    throw new ToolkitError(
      'ENGINE_MISSING',
      'markdownToHtml requires the optional peer dependency "marked" (npm install marked).',
      { cause },
    );
  }
  // A FRESH Marked instance per call: `marked.use()` mutates the shared
  // singleton, and leaking a safe-mode renderer into the caller's own marked
  // usage (or vice-versa) is exactly the kind of cross-talk a toolkit must
  // not create.
  // ESM exposes the class as the named `Marked` export; the CJS/legacy shape
  // hangs it off the `marked` default. Accept both.
  const Marked = mod.Marked ?? mod.marked?.Marked;
  if (!Marked || typeof Marked !== 'function') {
    throw new ToolkitError('ENGINE_MISSING', 'The installed "marked" export is unusable.');
  }
  const instance = new Marked();

  if (!allowRawHtml) {
    instance.use({
      renderer: {
        // Safe mode: every raw HTML token becomes escaped text.
        html({ text }: { text: string }) {
          return escapeHtml(text);
        },
        link(
          this: { parser: { parseInline(tokens: unknown): string } },
          token: {
            href: string;
            title?: string | null;
            tokens: unknown;
          },
        ) {
          const label = this.parser.parseInline(token.tokens);
          const safe = safeUrl(token.href);
          if (safe === null) return label; // Toolbay parity: unsafe href → text only
          const href = escapeHtml(safe);
          const title = token.title ? ` title="${escapeHtml(String(token.title))}"` : '';
          return `<a href="${href}"${title} target="_blank" rel="noopener noreferrer nofollow">${label}</a>`;
        },
        image(
          this: { parser: never },
          token: { href: string; title?: string | null; text: string },
        ) {
          const safe = safeUrl(token.href);
          if (safe === null) return escapeHtml(token.text); // dangerous src → alt text
          const src = escapeHtml(safe);
          const alt = escapeHtml(token.text);
          const title = token.title ? ` title="${escapeHtml(String(token.title))}"` : '';
          return `<img src="${src}" alt="${alt}"${title}>`;
        },
      },
    });
  }

  const parsed = instance.parse(markdown, {
    gfm: options?.gfm ?? true,
    breaks: options?.breaks ?? false,
    async: false,
  });
  if (typeof parsed !== 'string') {
    throw new ToolkitError('PROCESSING_FAILED', 'marked did not return synchronously.');
  }
  const final = allowRawHtml && sanitize ? sanitize(parsed) : parsed;
  if (final.length > limits.maxOutputChars) {
    throw new ToolkitError('LIMIT_EXCEEDED', 'markdownToHtml output exceeds the output limit.', {
      details: { chars: final.length, maxOutputChars: limits.maxOutputChars },
    });
  }
  return final;
}
