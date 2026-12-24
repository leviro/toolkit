/**
 * SQL formatter and minifier.
 *
 * The tokenizer, keyword tables and layout rules: token regex (string
 * literals, quoted identifiers, `--` and `/* *\/` comments preserved),
 * greedy multi-word keyword matching, and NEWLINE_BEFORE /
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
import {
  enforceOutputChars,
  enforceTextChars,
  type LimitsInput,
  requireBooleanOption,
  requireOptionsObject,
  requireString,
  resolveTextLimits,
  type TextLimits,
} from './limits.js';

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

const PUNCTUATION = new Set(['(', ')', ',', ';']);

function isWordBreak(c: string): boolean {
  return /\s/.test(c) || PUNCTUATION.has(c);
}

/**
 * Split SQL into words/strings/comments/punctuation, preserving quoted
 * literals.
 *
 * Hand-rolled scanner, NOT the obvious one-regex version: the regex
 * `'(?:[^']|'')*'|…|\/\*[\s\S]*?\*\/|…` is fine on well-formed SQL but
 * quadratic on adversarial input — an unterminated `/*` makes the lazy
 * comment branch scan to end-of-input from every `/*` start (CodeQL high
 * finding). Every branch here is a single forward scan (indexOf or a bounded
 * char loop), and the unterminated cases fall through to the word branch
 * exactly where the regex's alternation would have: an unterminated quote or
 * comment is tokenised as `[^\s(),;]+` from its start, same as the regex.
 */
function tokenize(sql: string): string[] {
  const tokens: string[] = [];
  const n = sql.length;
  let i = 0;
  while (i < n) {
    const c = sql[i] as string;
    if (c === "'" || c === '"') {
      // Quoted literal with doubled-quote escapes ('' / "").
      let j = i + 1;
      let closed = false;
      while (j < n) {
        if (sql[j] === c) {
          if (sql[j + 1] === c) {
            j += 2; // escaped quote: part of the literal
            continue;
          }
          j += 1;
          closed = true;
          break;
        }
        j += 1;
      }
      if (closed) {
        tokens.push(sql.slice(i, j));
        i = j;
        continue;
      }
      // Unterminated: fall through to the word branch (regex parity).
    } else if (c === '`') {
      const close = sql.indexOf('`', i + 1);
      if (close !== -1) {
        tokens.push(sql.slice(i, close + 1));
        i = close + 1;
        continue;
      }
    } else if (c === '-' && sql[i + 1] === '-') {
      // Line comment: always terminates at \n or end of input.
      const nl = sql.indexOf('\n', i);
      const end = nl === -1 ? n : nl;
      tokens.push(sql.slice(i, end));
      i = end;
      continue;
    } else if (c === '/' && sql[i + 1] === '*') {
      const close = sql.indexOf('*/', i + 2);
      if (close !== -1) {
        tokens.push(sql.slice(i, close + 2));
        i = close + 2;
        continue;
      }
      // Unterminated block comment: fall through to the word branch.
    } else if (PUNCTUATION.has(c)) {
      tokens.push(c);
      i += 1;
      continue;
    } else if (/\s/.test(c)) {
      i += 1;
      continue;
    }
    // Word branch: [^\s(),;]+
    let j = i;
    while (j < n && !isWordBreak(sql[j] as string)) j += 1;
    tokens.push(sql.slice(i, j));
    i = j;
  }
  return tokens;
}

const KEYWORDS_BY_LEN = [...KEYWORDS].sort((a, b) => b.split(' ').length - a.split(' ').length);

function collapsedNewlineLength(s: string): number {
  if (!s.includes('\n\n\n')) return s.length;
  let len = 0;
  let nlRun = 0;
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) === 10) {
      nlRun++;
      if (nlRun <= 2) len++;
    } else {
      nlRun = 0;
      len++;
    }
  }
  return len;
}

function formatSqlImpl(sql: string, upper: boolean, limits: TextLimits): string {
  const tokens = tokenize(sql);
  const lines: string[] = [];
  let cur = '';
  let curEffectiveLen = 0;
  let curTrimmedEndLen = 0;
  let paren = 0;
  let committedChars = 0;
  let hadLine = false;
  let pendingBlank = false;

  const checkPending = () => {
    if (curTrimmedEndLen === 0) return;
    const leadingTrim = !hadLine && cur.startsWith('  ') ? 2 : 0;
    const projected =
      (hadLine ? committedChars + (pendingBlank ? 2 : 1) : 0) + (curTrimmedEndLen - leadingTrim);
    enforceOutputChars(projected, limits, 'formatSql output');
  };

  const push = () => {
    const trimmed = cur.trimEnd();
    if (cur.trim()) {
      const lineText = hadLine ? trimmed : trimmed.trimStart();
      const leadingTrim = trimmed.length - lineText.length;
      const effectiveLineLen = curTrimmedEndLen - leadingTrim;
      if (hadLine) {
        committedChars += (pendingBlank ? 2 : 1) + effectiveLineLen;
      } else {
        committedChars = effectiveLineLen;
        hadLine = true;
      }
      pendingBlank = false;
      enforceOutputChars(committedChars, limits, 'formatSql output');
      lines.push(lineText);
    }
    cur = '';
    curEffectiveLen = 0;
    curTrimmedEndLen = 0;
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
      curEffectiveLen += 1;
      curTrimmedEndLen = curEffectiveLen;
      checkPending();
      paren++;
      continue;
    }
    if (rawTok === ')') {
      const trimmed = cur.trimEnd();
      const stripped = cur.length - trimmed.length;
      cur = `${trimmed})`;
      curEffectiveLen = curEffectiveLen - stripped + 1;
      curTrimmedEndLen = curEffectiveLen;
      checkPending();
      paren = Math.max(0, paren - 1);
      continue;
    }
    if (rawTok === ',') {
      const trimmed = cur.trimEnd();
      const stripped = cur.length - trimmed.length;
      cur = `${trimmed},`;
      curEffectiveLen = curEffectiveLen - stripped + 1;
      curTrimmedEndLen = curEffectiveLen;
      checkPending();
      if (paren === 0) push();
      continue;
    }
    if (rawTok === ';') {
      const trimmed = cur.trimEnd();
      const stripped = cur.length - trimmed.length;
      cur = `${trimmed};`;
      curEffectiveLen = curEffectiveLen - stripped + 1;
      curTrimmedEndLen = curEffectiveLen;
      push();
      if (hadLine) pendingBlank = true;
      lines.push('');
      continue;
    }

    if (isKw && paren === 0 && NEWLINE_BEFORE.has(kw as string)) {
      push();
      cur = `${display} `;
      curEffectiveLen = display.length + 1;
      curTrimmedEndLen = display.length;
      checkPending();
      continue;
    }
    if (isKw && paren === 0 && INDENT_AFTER.has(kw as string)) {
      push();
      cur = `  ${display} `;
      curEffectiveLen = 2 + display.length + 1;
      curTrimmedEndLen = 2 + display.length;
      checkPending();
      continue;
    }
    const dCollapsed = collapsedNewlineLength(display);
    const dTrimEnd = display.startsWith('--') ? display.trimEnd().length : dCollapsed;
    curTrimmedEndLen = curEffectiveLen + dTrimEnd;
    cur += `${display} `;
    curEffectiveLen += dCollapsed + 1;
    checkPending();
  }
  push();
  const out = lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  enforceOutputChars(out.length, limits, 'formatSql output');
  return out;
}

function minifySqlImpl(sql: string, limits: TextLimits): string {
  const parts: string[] = [];
  let outChars = 0;
  for (const token of tokenize(sql)) {
    // Comments carry no meaning in the executed statement; drop them.
    if (token.startsWith('--') || token.startsWith('/*')) continue;
    let piece = token;
    if (token !== '(' && token !== ')' && token !== ',' && token !== ';' && parts.length > 0) {
      piece = ` ${token}`;
    }
    outChars += piece.length;
    enforceOutputChars(outChars, limits, 'minifySql output');
    parts.push(piece);
  }
  return parts.join('');
}

export interface SqlOptions {
  /** Emit keywords UPPERCASE (default) or lowercase. */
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
  requireOptionsObject(options, 'formatSql');
  const upper = requireBooleanOption(options?.upper, 'upper', true);
  const limits = resolveTextLimits(options?.limits);
  enforceTextChars(sql, limits, 'formatSql input');
  return formatSqlImpl(sql, upper, limits);
}

/**
 * Minify SQL: strip comments and collapse all non-essential whitespace.
 * String literals are preserved exactly.
 */
export function minifySql(sql: string, options?: Omit<SqlOptions, 'upper'>): string {
  requireString(sql, 'sql');
  requireOptionsObject(options, 'minifySql');
  const limits = resolveTextLimits(options?.limits);
  enforceTextChars(sql, limits, 'minifySql input');
  return minifySqlImpl(sql, limits);
}
