/**
 * HTML → GFM Markdown (subpath `/html-to-markdown`, optional peer engine
 * `turndown`).
 *
 * The GFM table/strikethrough/task-list/highlighted-code rules:
 * heading-row detection (including the empty-`<thead>` tbody heuristic),
 * cell padding, alignment map, and the "keep tables without a heading row as
 * raw HTML" rule — with TurndownService defaults
 * `emDelimiter: '_'`, `strongDelimiter: '**'`, atx headings,
 * `-` bullets, fenced code.
 *
 * NODE / DOM NOTE (read this if you run on the server): turndown parses HTML
 * through the DOM. In a browser it uses the page's `DOMParser`; in Node it
 * falls back to its own bundled `@mixmark-io/domino` (MIT), which is why the
 * subpath works on Node with no setup. If you run in an environment with
 * neither (a worker with a stripped global, a SEA bundle that tree-shook
 * domino), pass `options.domParser` — any DOMParser-compatible object
 * (domino's, jsdom's, or `globalThis.DOMParser` from a polyfill). When it is
 * provided, THIS module parses the markup (wrapped in the same
 * `<x-turndown id="turndown-root">` element turndown itself uses) and hands
 * the resulting node to turndown, so the parser is fully yours.
 *
 * `turndown` is loaded through a dynamic import so a consumer without the
 * peer gets a typed `ENGINE_MISSING` at call time. That is also why this
 * entry is `async`.
 */
import { ToolkitError } from '@leviro/toolkit-core';
import {
  enforceOutputChars,
  enforceTextChars,
  formatInvalidValue,
  type LimitsInput,
  requireOptionsObject,
  requireString,
  resolveTextLimits,
} from './limits.js';

/** Any DOMParser-compatible parser (domino, jsdom, a polyfill, the browser's). */
export interface DomParserLike {
  parseFromString(
    markup: string,
    type: 'text/html',
  ): {
    getElementById(id: string): Element | null;
  };
}

export type HeadingStyle = 'atx' | 'setext';
export type BulletMarker = '-' | '*' | '+';
export type CodeBlockStyle = 'fenced' | 'indented';

export interface HtmlToMarkdownOptions {
  /** Inject a DOM parser instead of turndown's own (see module note). */
  domParser?: DomParserLike;
  /** Default `'atx'` (component default). */
  headingStyle?: HeadingStyle;
  /** Default `'-'` (component default). */
  bulletListMarker?: BulletMarker;
  /** Default `'fenced'` (component default). */
  codeBlockStyle?: CodeBlockStyle;
  limits?: LimitsInput;
}

const HEADING_STYLES: HeadingStyle[] = ['atx', 'setext'];
const BULLET_MARKERS: BulletMarker[] = ['-', '*', '+'];
const CODE_BLOCK_STYLES: CodeBlockStyle[] = ['fenced', 'indented'];

// --- turndown-plugin-gfm reimplemented as pure-TS Turndown rules ---
// (self-contained: no CDN plugin load, the gfm rules live here.)

type TurndownServiceCtor = new (
  options?: Record<string, unknown>,
) => {
  addRule(name: string, rule: Record<string, unknown>): void;
  keep(filter: unknown): void;
  turndown(input: string | Node): string;
};

function isFirstTbody(element: Node): boolean {
  const previousSibling = element.previousSibling;
  return (
    element.nodeName === 'TBODY' &&
    (!previousSibling ||
      (previousSibling.nodeName === 'THEAD' && /^\s*$/i.test(previousSibling.textContent ?? '')))
  );
}

function isHeadingRow(tr: Node | undefined): boolean {
  if (!tr) return false;
  const parentNode = tr.parentNode;
  if (!parentNode) return false;
  return (
    parentNode.nodeName === 'THEAD' ||
    (parentNode.firstChild === tr &&
      (parentNode.nodeName === 'TABLE' || isFirstTbody(parentNode)) &&
      tr.childNodes.length > 0 &&
      Array.from(tr.childNodes).every((n) => n.nodeName === 'TH'))
  );
}

function cell(content: string, node: Element): string {
  const siblings = node.parentNode?.childNodes;
  let index = -1;
  if (siblings) {
    for (let i = 0; i < siblings.length; i++) {
      if (siblings[i] === node) {
        index = i;
        break;
      }
    }
  }
  const prefix = index === 0 ? '| ' : ' ';
  return `${prefix + content} |`;
}

const highlightRegExp = /highlight-(?:text|source)-([a-z0-9]+)/;
const alignMap: ReadonlyMap<string, string> = new Map([
  ['left', ':--'],
  ['right', '--:'],
  ['center', ':-:'],
]);

function applyGfm(td: {
  addRule(name: string, rule: Record<string, unknown>): void;
  keep(filter: unknown): void;
}): void {
  // highlightedCodeBlock
  td.addRule('highlightedCodeBlock', {
    filter: (node: Node) => {
      const firstChild = node.firstChild;
      return (
        node.nodeName === 'DIV' &&
        highlightRegExp.test((node as Element).className) &&
        firstChild != null &&
        firstChild.nodeName === 'PRE'
      );
    },
    replacement: (_content: string, node: Element, options: Record<string, unknown>) => {
      const className = (node as Element).className || '';
      const match = className.match(highlightRegExp);
      const language = match ? match[1] : '';
      const fence = (options.fence as string | undefined) ?? '```';
      return (
        '\n\n' +
        fence +
        language +
        '\n' +
        (node.firstChild?.textContent ?? '') +
        '\n' +
        fence +
        '\n\n'
      );
    },
  });

  // strikethrough
  td.addRule('strikethrough', {
    filter: (node: Node) => ['DEL', 'S', 'STRIKE'].includes(node.nodeName),
    replacement: (content: string) => `~~${content}~~`,
  });

  // tables — keep tables without a heading row as raw HTML
  td.keep(
    (node: Node) =>
      node.nodeName === 'TABLE' &&
      !isHeadingRow((node as HTMLTableElement).rows[0] as Node | undefined),
  );

  td.addRule('tableCell', {
    filter: ['th', 'td'],
    replacement: (content: string, node: Element) => cell(content, node),
  });

  td.addRule('tableRow', {
    filter: 'tr',
    replacement: (content: string, node: Element) => {
      const row = node as HTMLTableRowElement;
      let borderCells = '';
      if (isHeadingRow(row)) {
        for (let i = 0; i < row.childNodes.length; i++) {
          const childNode = row.childNodes[i] as Element;
          let border = '---';
          const align = (childNode.getAttribute('align') ?? '').toLowerCase();
          if (align) border = alignMap.get(align) ?? border;
          borderCells += cell(border, childNode);
        }
      }
      return `\n${content}${borderCells ? `\n${borderCells}` : ''}`;
    },
  });

  td.addRule('table', {
    filter: (node: Node) =>
      node.nodeName === 'TABLE' &&
      isHeadingRow((node as HTMLTableElement).rows[0] as Node | undefined),
    replacement: (content: string) => {
      const normalized = content.replace('\n\n', '\n');
      return `\n\n${normalized}\n\n`;
    },
  });

  td.addRule('tableSection', {
    filter: ['thead', 'tbody', 'tfoot'],
    replacement: (content: string) => content,
  });

  // taskListItems
  td.addRule('taskListItems', {
    filter: (node: Node) =>
      (node as HTMLInputElement).type === 'checkbox' && node.parentNode?.nodeName === 'LI',
    replacement: (_content: string, node: Element) =>
      `${(node as HTMLInputElement).checked ? '[x]' : '[ ]'} `,
  });
}

/**
 * Convert HTML to GitHub-Flavoured Markdown. Async because the `turndown`
 * peer engine is loaded lazily (typed `ENGINE_MISSING` when absent).
 */
export async function htmlToMarkdown(
  html: string,
  options?: HtmlToMarkdownOptions,
): Promise<string> {
  requireString(html, 'html');
  requireOptionsObject(options, 'htmlToMarkdown');
  const headingStyle = options?.headingStyle === undefined ? 'atx' : options.headingStyle;
  if (typeof headingStyle !== 'string' || !HEADING_STYLES.includes(headingStyle)) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `Unknown headingStyle: ${formatInvalidValue(headingStyle)}.`,
      {
        details: { allowed: HEADING_STYLES },
      },
    );
  }
  const bulletListMarker = options?.bulletListMarker === undefined ? '-' : options.bulletListMarker;
  if (typeof bulletListMarker !== 'string' || !BULLET_MARKERS.includes(bulletListMarker)) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `Unknown bulletListMarker: ${formatInvalidValue(bulletListMarker)}.`,
      {
        details: { allowed: BULLET_MARKERS },
      },
    );
  }
  const codeBlockStyle = options?.codeBlockStyle === undefined ? 'fenced' : options.codeBlockStyle;
  if (typeof codeBlockStyle !== 'string' || !CODE_BLOCK_STYLES.includes(codeBlockStyle)) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `Unknown codeBlockStyle: ${formatInvalidValue(codeBlockStyle)}.`,
      {
        details: { allowed: CODE_BLOCK_STYLES },
      },
    );
  }
  if (
    options?.domParser !== undefined &&
    (options.domParser === null ||
      typeof options.domParser !== 'object' ||
      typeof options.domParser.parseFromString !== 'function')
  ) {
    throw new ToolkitError(
      'INVALID_INPUT',
      'htmlToMarkdown: domParser must expose parseFromString(markup, type).',
    );
  }

  const limits = resolveTextLimits(options?.limits);
  enforceTextChars(html, limits, 'htmlToMarkdown input');

  let TurndownService: TurndownServiceCtor | undefined;
  try {
    const mod = (await import('turndown')) as unknown as { default?: TurndownServiceCtor };
    TurndownService = mod.default;
  } catch (cause) {
    throw new ToolkitError(
      'ENGINE_MISSING',
      'htmlToMarkdown requires the optional peer dependency "turndown" (npm install turndown).',
      { cause },
    );
  }
  if (typeof TurndownService !== 'function') {
    throw new ToolkitError('ENGINE_MISSING', 'The installed "turndown" export is unusable.');
  }

  const td = new TurndownService({
    headingStyle,
    bulletListMarker,
    codeBlockStyle,
    emDelimiter: '_',
    strongDelimiter: '**',
  });
  applyGfm(td);

  let input: string | Node = html;
  if (options?.domParser) {
    // Mirror turndown's own RootNode wrapping: the custom element guarantees
    // fragments land in a single, identifiable root regardless of parser.
    const doc = options.domParser.parseFromString(
      `<x-turndown id="turndown-root">${html}</x-turndown>`,
      'text/html',
    );
    if (
      doc === null ||
      doc === undefined ||
      typeof doc !== 'object' ||
      typeof doc.getElementById !== 'function'
    ) {
      throw new ToolkitError(
        'MALFORMED_INPUT',
        'htmlToMarkdown: the injected DOM parser returned an invalid document.',
      );
    }
    const root = doc.getElementById('turndown-root');
    if (!root) {
      throw new ToolkitError(
        'MALFORMED_INPUT',
        'htmlToMarkdown: the injected DOM parser returned no root element.',
      );
    }
    input = root;
  }

  // Note: turndown produces the Markdown output atomically before maxOutputChars
  // can be checked on the returned string.
  const out = td.turndown(input);
  enforceOutputChars(out.length, limits, 'htmlToMarkdown output');
  return out;
}
