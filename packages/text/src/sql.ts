/**
 * SQL formatter and minifier.
 *
 * The tokenizer, keyword tables and layout rules are a port of Toolbay's
 * `SqlFormatter.tsx` (see PROVENANCE.md): the same token regex (string
 * literals, quoted identifiers, `--` and `/* *\/` comments preserved), the
 * same greedy multi-word keyword matching, the same NEWLINE_BEFORE /
 * INDENT_AFTER clause sets, the same paren tracking and blank-line collapsing.
 * `formatSql` is dialect-agnostic by design — it knows the common ANSI
 * keywords above and leaves everything else alone; exotic dialect syntax
 * (window frames, dialect DDL) is passed through, not interpreted.
 *
 * `minifySql` is Toolkit-new (the component only formatted): it reuses the
 * same tokenizer, DROPS comments, and emits tokens with single-space
 * separation, tight around `( ) , ;`. It is a whitespace-and-comment minifier
 * — it never rewrites, reorders, or removes SQL itself.
 *
 * The tokenizer regex has no nested quantifiers (each alternative is a linear
 * scan to its terminator), so pathological input costs O(n), not exponential.
 */
import { ToolkitError } from '@leviro/toolkit-core';
import { enforceTextChars, type LimitsInput, requireString, resolveTextLimits } from './limits.js';

const KEYWORDS = [
  'SELECT',
  'FROM',
  'WHERE',
  'AND',
  'OR',
  'NOT',
  'INSERT INTO',
  'VALUES',
  'UPDATE',
  'SET',
  'DELETE',
  'CREATE TABLE',
  'ALTER TABLE',
  'DROP TABLE',
  'INNER JOIN',
  'LEFT JOIN',
  'RIGHT JOIN',
  'FULL JOIN',
  'CROSS JOIN',
  'JOIN',
  'ON',
  'GROUP BY',
  'ORDER BY',
  'HAVING',
  'LIMIT',
  'OFFSET',
  'UNION ALL',
  'UNION',
  'AS',
  'DISTINCT',
  'IN',
  'LIKE',
  'BETWEEN',
  'IS NULL',
  'IS NOT NULL',
  'CASE',
  'WHEN',
  'THEN',
  'ELSE',
  'END',
  'ASC',
  'DESC',
  'INTO',
  'COUNT',
  'SUM',
  'AVG',
  'MIN',
  'MAX',
];

/** clauses that start a new (top-level) line */
const NEWLINE_BEFORE = new Set([
  'SELECT',
  'FROM',
  'WHERE',
  'INSERT INTO',
  'VALUES',
  'UPDATE',
  'SET',
  'DELETE',
  'INNER JOIN',
  'LEFT JOIN',
  'RIGHT JOIN',
  'FULL JOIN',
  'CROSS JOIN',
  'JOIN',
  'GROUP BY',
  'ORDER BY',
  'HAVING',
  'LIMIT',
  'OFFSET',
  'UNION',
  'UNION ALL',
]);

const INDENT_AFTER = new Set(['AND', 'OR', 'ON', 'WHEN']);

/** Split SQL into words/strings/comments/punctuation, preserving quoted literals. */
function tokenize(sql: string): string[] {
  const tokens: string[] = [];
  const re = /'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|--[^\n]*|\/\*[\s\S]*?\*\/|[(),;]|[^\s(),;]+/g;
  for (let m = re.exec(sql); m !== null; m = re.exec(sql)) tokens.push(m[0]);
  return tokens;
}

const KEYWORDS_BY_LEN = [...KEYWORDS].sort((a, b) => b.split(' ').length - a.split(' ').length);

function formatSqlImpl(sql: string, upper: boolean): string {
  const tokens = tokenize(sql);
  const lines: string[] = [];
  let cur = '';
  let paren = 0;

  const push = () => {
    if (cur.trim()) lines.push(cur.trimEnd());
    cur = '';
  };

  for (let i = 0; i < tokens.length; i++) {
    // Try to match multi-word keywords greedily.
    let kw: string | null = null;
    for (const k of KEYWORDS_BY_LEN) {
      const words = k.split(' ');
      const slice = tokens
        .slice(i, i + words.length)
        .join(' ')
        .toUpperCase();
      if (slice === k) {
        kw = k;
        i += words.length - 1;
        break;
      }
    }
    const rawTok = kw ?? tokens[i] ?? '';
    const isKw = kw !== null;
    const display = isKw && upper ? (kw as string) : isKw ? (kw as string).toLowerCase() : rawTok;

    if (rawTok === '(') {
      cur += '(';
      paren++;
      continue;
    }
    if (rawTok === ')') {
      cur = `${cur.trimEnd()})`;
      paren = Math.max(0, paren - 1);
      continue;
    }
    if (rawTok === ',') {
      cur = `${cur.trimEnd()},`;
      if (paren === 0) push();
      continue;
    }
    if (rawTok === ';') {
      cur = `${cur.trimEnd()};`;
      push();
      lines.push('');
      continue;
    }

    if (isKw && paren === 0 && NEWLINE_BEFORE.has(kw as string)) {
      push();
      cur = `${display} `;
      continue;
    }
    if (isKw && paren === 0 && INDENT_AFTER.has(kw as string)) {
      push();
      cur = `  ${display} `;
      continue;
    }
    cur += `${display} `;
  }
  push();
  return lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function minifySqlImpl(sql: string): string {
  const parts: string[] = [];
  for (const token of tokenize(sql)) {
    // Comments carry no meaning in the executed statement; drop them.
    if (token.startsWith('--') || token.startsWith('/*')) continue;
    if (token === '(' || token === ')' || token === ',' || token === ';') {
      parts.push(token);
    } else if (parts.length > 0) {
      parts.push(` ${token}`);
    } else {
      parts.push(token);
    }
  }
  return parts.join('');
}

export interface SqlOptions {
  /** Emit keywords UPPERCASE (default, component default) or lowercase. */
  upper?: boolean;
  limits?: LimitsInput;
}

/**
 * Pretty-print SQL: one clause per line, indented AND/OR/ON/WHEN, tight
 * punctuation, statements separated by a blank line. Quoted literals and
 * comments survive untouched (a formatter that rewrites `'it''s'` would be
 * corrupting data).
 */
export function formatSql(sql: string, options?: SqlOptions): string {
  requireString(sql, 'sql');
  const limits = resolveTextLimits(options?.limits);
  enforceTextChars(sql, limits, 'formatSql input');
  const out = formatSqlImpl(sql, options?.upper ?? true);
  if (out.length > limits.maxOutputChars) {
    throw new ToolkitError('LIMIT_EXCEEDED', 'formatSql output exceeds the output limit.', {
      details: { chars: out.length, maxOutputChars: limits.maxOutputChars },
    });
  }
  return out;
}

/**
 * Minify SQL: strip comments and collapse all non-essential whitespace.
 * String literals are preserved exactly. Toolkit-new (see module note).
 */
export function minifySql(sql: string, options?: Omit<SqlOptions, 'upper'>): string {
  requireString(sql, 'sql');
  const limits = resolveTextLimits(options?.limits);
  enforceTextChars(sql, limits, 'minifySql input');
  const out = minifySqlImpl(sql);
  if (out.length > limits.maxOutputChars) {
    throw new ToolkitError('LIMIT_EXCEEDED', 'minifySql output exceeds the output limit.', {
      details: { chars: out.length, maxOutputChars: limits.maxOutputChars },
    });
  }
  return out;
}
