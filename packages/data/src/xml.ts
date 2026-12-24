/**
 * XML parsing and building via fast-xml-parser, with bounded entity
 * expansion — the billion-laughs defense fast-xml-parser does not provide.
 *
 * `ignoreAttributes: false`, `attributeNamePrefix: '@_'`,
 * builder `format: true`. Tag-value number inference (parseTagValue) keeps
 * its default.
 *
 * Entity handling: the parser's native expansion (`processEntities: true`)
 * is unbounded: a 2 KB DTD
 * of nested entity references (`<!ENTITY a "1MB">`, `b = &a;&a;`, ×25)
 * expands to gigabytes at parse time. Here the parser runs with
 * `processEntities: false` and a DOCTYPE-stripped document, then OUR expander
 * walks the parsed tree and replaces `&name;` / `&#nn;` / `&#xhh;` references
 * under four budgets: a definition cap, a total-expansion character budget,
 * a node budget charged before each cell's expansion allocates, and cycle
 * detection (a self-referencing entity is MALFORMED_INPUT, not a hang).
 * Built-in entities (&amp; &lt; &gt; &quot; &apos;) and numeric references
 * decode exactly as the native path did, so entity-free and simple-entity
 * documents are byte-identical to the native path's output.
 */

import { ToolkitError } from '@leviro/toolkit-core';
import { XMLBuilder, XMLParser } from 'fast-xml-parser';
import { validateXmlRootName } from './internal.js';
import {
  assertOptionsObject,
  checkDepth,
  countNodes,
  type DataLimits,
  enforceInputChars,
  enforceOutputChars,
  type LimitsInput,
  resolveLimits,
  safeErrorMessage,
  stripBom,
} from './limits.js';

// A Map, not a plain object: the reference name comes from untrusted input,
// and `BUILTIN_ENTITIES['constructor']` on an object literal would resolve to
// Object's constructor — a truthy non-string that then crashes the expander
// with a raw TypeError instead of staying literal. Map.get is own-property-
// safe by construction; custom DOCTYPE entities already live in a Map.
const BUILTIN_ENTITIES: ReadonlyMap<string, string> = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
]);

const ENTITY_DEF = /<!ENTITY\s+(?!%)([A-Za-z_:][\w.:.-]*)\s+(?:"([^"]*)"|'([^']*)')\s*>/g;

/**
 * Strip DOCTYPE declarations and collect the internal-subset entity
 * definitions, in a single linear pass.
 *
 * Hand-written scanner, not a regex: the regex version
 * (`/<!DOCTYPE[^>[]*\[([\s\S]*?)\]\s*>/g`) was flagged by CodeQL's ReDoS
 * analysis as slow on DOCTYPE-heavy input. The scanner visits every character
 * at most once and never rescans a position, so it is linear by construction —
 * the same "linearity, not speed" standard the text package's scanners meet.
 *
 * At each `<!DOCTYPE`: scan forward to the first `[` or `>`. A `[` opens the
 * internal subset — definitions are read from up to the first `]` (under the
 * same definition cap as before) and the declaration ends past `]` plus
 * optional whitespace plus `>` (the `>` is not required: a truncated subset
 * still yields its entities, and the parser judges the remainder). A `>` ends
 * a bare declaration. If neither bracket appears before EOF the remainder is
 * kept verbatim and stripping stops — such a document has no well-formed
 * DOCTYPE and is rejected downstream regardless.
 */
function stripDoctypes(text: string, entities: Map<string, string>, limits: DataLimits): string {
  const isWs = (c: string | undefined) => c === ' ' || c === '\t' || c === '\r' || c === '\n';
  let out = '';
  let i = 0;
  let defCount = 0;
  for (;;) {
    const start = text.indexOf('<!DOCTYPE', i);
    if (start === -1) {
      out += text.slice(i);
      break;
    }
    out += text.slice(i, start);
    let j = start + '<!DOCTYPE'.length;
    while (j < text.length && text[j] !== '[' && text[j] !== '>') {
      if (text[j] === '"' || text[j] === "'") {
        const quote = text[j];
        j++;
        while (j < text.length && text[j] !== quote) j++;
        if (j >= text.length) break;
      }
      j++;
    }
    if (j >= text.length) {
      out += text.slice(start);
      break;
    }
    if (text[j] === '[') {
      let k = j + 1;
      let close = -1;
      while (k < text.length) {
        const ch = text[k];
        if (ch === '"' || ch === "'") {
          const quote = ch;
          k++;
          while (k < text.length && text[k] !== quote) k++;
          if (k >= text.length) break;
          k++;
          continue;
        }
        if (ch === ']') {
          close = k;
          break;
        }
        k++;
      }
      if (close === -1) {
        out += text.slice(start);
        break;
      }
      for (const def of text.slice(j + 1, close).matchAll(ENTITY_DEF)) {
        defCount++;
        if (defCount > limits.maxEntityDefinitions) {
          throw new ToolkitError(
            'LIMIT_EXCEEDED',
            `XML declares more than ${limits.maxEntityDefinitions} entities.`,
            {
              details: { definitions: defCount, maxEntityDefinitions: limits.maxEntityDefinitions },
            },
          );
        }
        const name = def[1];
        if (name !== undefined) entities.set(name, def[2] ?? def[3] ?? '');
      }
      j = close + 1;
      while (j < text.length && isWs(text[j])) j++;
      if (j < text.length && text[j] === '>') j++;
    } else {
      j++; // past the '>'
      while (j < text.length && isWs(text[j])) j++;
    }
    i = j;
  }
  return out;
}

interface ExpansionState {
  chars: number;
  limits: DataLimits;
  entities: Map<string, string>;
}

/**
 * Expand entity references in one string. Iterative over the text, recursive
 * over entity bodies (depth ≤ definition count, cycles rejected). Unknown
 * references stay literal — matching the native parser's behaviour for
 * undefined entities.
 */
function expandEntityRefs(text: string, state: ExpansionState, chain: Set<string>): string {
  if (!text.includes('&')) return text;
  let out = '';
  let i = 0;
  while (i < text.length) {
    const amp = text.indexOf('&', i);
    if (amp === -1) {
      out += text.slice(i);
      break;
    }
    out += text.slice(i, amp);
    // Bounded reference scan: a reference is `&name;` and names are short; a
    // `;` hundreds of chars away is prose, not a reference. The search is
    // capped at 256 chars — the old unbounded `indexOf(';', amp + 1)`
    // rescanned the whole tail per `&`, which is quadratic on `&`-heavy
    // input (100k bare ampersands ≈ 10^10 character visits).
    let semi = -1;
    const scanEnd = Math.min(text.length, amp + 257);
    for (let k = amp + 1; k < scanEnd; k++) {
      const ch = text[k];
      if (ch === ';') {
        semi = k;
        break;
      }
      if (ch === '&' || ch === '<' || ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
        break;
      }
    }
    if (semi === -1) {
      out += '&';
      i = amp + 1;
      continue;
    }
    const ref = text.slice(amp + 1, semi);
    if (ref.startsWith('#')) {
      const hex = ref[1] === 'x' || ref[1] === 'X';
      const validNumeric = hex ? /^#[xX][0-9a-fA-F]+$/.test(ref) : /^#[0-9]+$/.test(ref);
      const code = validNumeric
        ? Number.parseInt(hex ? ref.slice(2) : ref.slice(1), hex ? 16 : 10)
        : -1;
      if (!validNumeric || !Number.isFinite(code) || code < 0 || code > 0x10ffff) {
        out += text.slice(amp, semi + 1);
        i = semi + 1;
        continue;
      }
      let ch: string;
      try {
        ch = String.fromCodePoint(code);
      } catch {
        out += text.slice(amp, semi + 1);
        i = semi + 1;
        continue;
      }
      out += ch;
      state.chars += ch.length;
      i = semi + 1;
      continue;
    }
    const body = BUILTIN_ENTITIES.get(ref) ?? state.entities.get(ref);
    if (body === undefined) {
      out += text.slice(amp, semi + 1);
      i = semi + 1;
      continue;
    }
    if (chain.has(ref)) {
      throw new ToolkitError('MALFORMED_INPUT', `Cyclic XML entity "&${ref};".`, {
        details: { entity: ref, chain: [...chain] },
      });
    }
    state.chars += body.length;
    if (state.chars > state.limits.maxEntityExpansionChars) {
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `XML entity expansion exceeds the limit of ${state.limits.maxEntityExpansionChars} characters.`,
        {
          details: {
            expandedChars: state.chars,
            maxEntityExpansionChars: state.limits.maxEntityExpansionChars,
          },
        },
      );
    }
    chain.add(ref);
    out += expandEntityRefs(body, state, chain);
    chain.delete(ref);
    i = semi + 1;
  }
  if (state.chars > state.limits.maxEntityExpansionChars) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `XML entity expansion exceeds the limit of ${state.limits.maxEntityExpansionChars} characters.`,
      {
        details: {
          expandedChars: state.chars,
          maxEntityExpansionChars: state.limits.maxEntityExpansionChars,
        },
      },
    );
  }
  return out;
}

/** Write back a possibly-`__proto__` key without tripping the prototype setter. */
function setCell(target: object, key: string | number, value: unknown): void {
  if (key === '__proto__') {
    Object.defineProperty(target, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  } else {
    (target as Record<string | number, unknown>)[key] = value;
  }
}

/**
 * Walk the parsed tree in place, charging the node budget per visited node
 * and — when `expand` — resolving entity references in every string.
 * Iterative: the tree can be 10 MB deep in flow form and a recursive walker
 * would blow the stack before the depth budget ever ran.
 *
 * The node budget is charged on EVERY parse, entity-free documents
 * included: maxNodes is a limit on the returned tree's size, not a
 * billion-laughs-only guard (acceptance fix — a large plain document
 * previously skipped the walk entirely and never hit the budget). The
 * expansion-char budget in `expandEntityRefs` still bounds the entity axis;
 * together they bound both with typed errors. (The parse tree itself is
 * allocated by the parser and bounded by the input budget; this walk is the
 * only place the toolkit allocates per expansion.)
 */
function walkAndExpandInPlace(
  root: unknown,
  entities: Map<string, string>,
  limits: DataLimits,
  expand: boolean,
): void {
  const state: ExpansionState = { chars: 0, limits, entities };
  type Frame = { value: unknown; parent?: object; key?: string | number };
  const stack: Frame[] = [{ value: root }];
  let nodes = 0;
  while (stack.length > 0) {
    const frame = stack.pop();
    if (!frame) break;
    nodes++;
    if (nodes > limits.maxNodes) {
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `XML document exceeds the node limit of ${limits.maxNodes} nodes.`,
        { details: { nodes, maxNodes: limits.maxNodes } },
      );
    }
    const { value } = frame;
    if (typeof value === 'string') {
      if (expand) {
        const expanded = expandEntityRefs(value, state, new Set());
        if (expanded !== value && frame.parent && frame.key !== undefined) {
          setCell(frame.parent, frame.key, expanded);
        }
      }
      continue;
    }
    if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i--)
        stack.push({ value: value[i], parent: value, key: i });
      continue;
    }
    if (
      value !== null &&
      typeof value === 'object' &&
      !(value instanceof Date) &&
      !(value instanceof Uint8Array)
    ) {
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record);
      for (let i = keys.length - 1; i >= 0; i--) {
        const key = keys[i];
        if (key !== undefined) stack.push({ value: record[key], parent: record, key });
      }
    }
  }
}

export interface ParseXmlOptions {
  limits?: LimitsInput;
}

/**
 * Parse an XML document.
 *
 * Attributes become `@_`-prefixed keys; repeated
 * elements become arrays; numeric tag values are inferred as numbers (the
 * parser default). DTD entities are expanded under the
 * budgets documented at the top of this file; undefined entity references
 * remain literal text.
 *
 * @throws ToolkitError `MALFORMED_INPUT` on invalid XML, cyclic entities, or
 *   native parser rejections (including its own nesting cap); `LIMIT_EXCEEDED`
 *   past the input/depth/node/entity budgets.
 */
export function parseXml(input: string, options: ParseXmlOptions = {}): unknown {
  if (typeof input !== 'string') {
    throw new ToolkitError('INVALID_INPUT', `input must be a string, got ${typeof input}.`);
  }
  assertOptionsObject(options);
  const limits = resolveLimits(options.limits);
  enforceInputChars(input, limits, 'XML');
  const text = stripBom(input);

  // Extract DTD entities, then remove the DOCTYPE: the parser runs without
  // native entity expansion, so the subset would otherwise be ignored (or,
  // with it enabled, unbounded).
  const entities = new Map<string, string>();
  const stripped = stripDoctypes(text, entities, limits);

  let doc: unknown;
  try {
    doc = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: '@_',
      processEntities: false,
    }).parse(stripped);
  } catch (error) {
    throw new ToolkitError('MALFORMED_INPUT', `Invalid XML: ${safeErrorMessage(error)}`);
  }

  // The walk ALWAYS runs — it charges the node budget even for documents
  // without entities (acceptance fix). Entity resolution inside it runs
  // only when there is something to resolve.
  walkAndExpandInPlace(doc, entities, limits, entities.size > 0 || stripped.includes('&'));
  checkDepth(doc, limits, 'XML document');
  return doc;
}

export interface SerializeXmlOptions {
  /** Pretty-print with indentation. Default true. */
  format?: boolean;
  /** Indent string for `format: true`. Default two spaces. */
  indent?: string;
  /** Wrap the value under this root element name. Default: use the value's own keys. */
  rootName?: string;
  limits?: LimitsInput;
}

/**
 * Build an XML document from a parsed-shaped value: `@_`-prefixed keys become
 * attributes, arrays become repeated elements, everything else becomes child
 * elements. Builder configuration `format: true`; the depth budget guards
 * the builder's recursion (a 100k-deep object would stack-overflow before
 * any error surfaced), and the output cap bounds the result.
 */
export function serializeXml(value: unknown, options: SerializeXmlOptions = {}): string {
  assertOptionsObject(options);
  const limits = resolveLimits(options.limits);
  if (options.format !== undefined && typeof options.format !== 'boolean') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `format must be a boolean, got ${typeof options.format}.`,
    );
  }
  if (options.indent !== undefined && typeof options.indent !== 'string') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `indent must be a string, got ${typeof options.indent}.`,
    );
  }
  if (options.rootName !== undefined) {
    validateXmlRootName(options.rootName, 'rootName');
  }
  countNodes(value, limits, 'XML value');
  let data: unknown = value;
  if (options.rootName !== undefined) {
    data = { [options.rootName]: value ?? '' };
  }
  let out: string;
  try {
    out = new XMLBuilder({
      ignoreAttributes: false,
      attributeNamePrefix: '@_',
      format: options.format ?? true,
      indentBy: options.indent ?? '  ',
    }).build(data);
  } catch (error) {
    throw new ToolkitError('PROCESSING_FAILED', `Could not build XML: ${safeErrorMessage(error)}`);
  }
  enforceOutputChars(out.length, limits);
  return out;
}
