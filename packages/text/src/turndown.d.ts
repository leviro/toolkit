/**
 * Minimal structural types for the `turndown` optional peer.
 *
 * Turndown 7.x ships no bundled TypeScript types (its community types are a
 * separate, stale package), and the toolkit's rule is that new dependencies
 * are `marked` + `turndown` only — so instead of adding a `@types/*` package
 * we declare exactly the surface this port uses. Keep it minimal: widening it
 * here would be inventing an API contract we have not verified.
 */
declare module 'turndown' {
  export interface TurndownRule {
    filter: unknown;
    replacement(content: string, node: Element, options: Record<string, unknown>): string;
  }
  export interface TurndownServiceOptions {
    headingStyle?: 'atx' | 'setext';
    bulletListMarker?: '-' | '*' | '+';
    codeBlockStyle?: 'fenced' | 'indented';
    emDelimiter?: string;
    strongDelimiter?: string;
    [key: string]: unknown;
  }
  export default class TurndownService {
    constructor(options?: TurndownServiceOptions);
    addRule(name: string, rule: TurndownRule): void;
    keep(filter: unknown): void;
    turndown(input: string | Node): string;
  }
}
