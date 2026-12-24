import { describe, expect, it } from 'vitest';
import { formatSql, minifySql } from '../src/sql.js';

const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    return (err as { code?: string }).code ?? 'NO_CODE';
  }
  throw new Error('expected a throw');
};

describe('formatSql', () => {
  it('puts clauses on their own lines and uppercases keywords', () => {
    expect(formatSql('select a,b from t where x=1')).toBe('SELECT a,\nb\nFROM t\nWHERE x=1');
  });

  it('upper:false lowercases keywords, identifiers untouched', () => {
    expect(formatSql('SELECT Name FROM Users', { upper: false })).toBe('select Name\nfrom Users');
  });

  it('indents AND/OR/ON/WHEN after a push', () => {
    const out = formatSql('select a from t where x=1 and y=2');
    expect(out).toContain('\n  AND y=2');
  });

  it('greedy multi-word keywords match before singles', () => {
    expect(formatSql('group by a')).toBe('GROUP BY a');
    expect(formatSql('order by a')).toBe('ORDER BY a');
    expect(formatSql('union all select 1')).toContain('UNION ALL');
  });

  it('preserves string literals exactly (a formatter must not corrupt data)', () => {
    const out = formatSql("select 'it''s' from t");
    expect(out).toContain("'it''s'");
  });

  it('preserves comments', () => {
    const out = formatSql('select a -- keep me\nfrom t');
    expect(out).toContain('-- keep me');
  });

  it('is dialect-agnostic: unknown syntax passes through (keywords still fold)', () => {
    const exotic = 'select a from t window frame rows between 1 preceding and 1 following';
    const out = formatSql(exotic);
    expect(out).toContain('window frame rows');
    expect(out).toContain('preceding');
    // 'between'/'and' are in the keyword table — dialect syntax is passed
    // through as TOKENS, keywords still normalise. That is the component.
    expect(out).toContain('BETWEEN');
    expect(out).toContain('AND');
  });
});

describe('minifySql (Toolkit-new)', () => {
  it('drops comments and collapses whitespace, literals preserved', () => {
    expect(minifySql('select a /* c */ , b -- x\nfrom t')).toBe('select a, b from t');
  });

  it('never rewrites: keyword case and literal content survive', () => {
    expect(minifySql("SELECT 'A  B' FROM T")).toBe("SELECT 'A  B' FROM T");
  });

  it('empty input yields ""', () => {
    expect(minifySql('   ')).toBe('');
  });
});

describe('sql — errors and limits', () => {
  it('rejects non-string input', () => {
    expect(codeOf(() => formatSql(5 as never))).toBe('INVALID_INPUT');
    expect(codeOf(() => minifySql(null as never))).toBe('INVALID_INPUT');
  });

  it('enforces input and output budgets', () => {
    expect(codeOf(() => formatSql('x'.repeat(100), { limits: { maxInputChars: 10 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
    expect(codeOf(() => minifySql('x'.repeat(100), { limits: { maxInputChars: 10 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
  });

  it('adversarial: an unterminated string literal is a linear scan, not a hang', () => {
    const sql = `select '${'a'.repeat(200_000)}`;
    const t = performance.now();
    expect(() => minifySql(sql)).not.toThrow();
    expect(performance.now() - t).toBeLessThan(2000);
  });

  it('adversarial: a wall of comment openers does not blow up', () => {
    const sql = `/*${'a'.repeat(200_000)}`;
    const t = performance.now();
    expect(() => formatSql(sql)).not.toThrow();
    expect(performance.now() - t).toBeLessThan(2000);
  });

  it('enforces exact maxOutputChars boundaries and rejects invalid option types', () => {
    expect(formatSql('select 1;', { limits: { maxOutputChars: 9 } })).toBe('SELECT 1;');
    expect(codeOf(() => formatSql('select 1;', { limits: { maxOutputChars: 8 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
    // Leading INDENT_AFTER keywords trim their leading indent on the first line.
    for (const kw of ['and', 'or', 'on', 'when']) {
      const expected = `${kw.toUpperCase()} x`;
      expect(formatSql(`${kw} x`, { limits: { maxOutputChars: expected.length } })).toBe(expected);
      expect(
        codeOf(() => formatSql(`${kw} x`, { limits: { maxOutputChars: expected.length - 1 } })),
      ).toBe('LIMIT_EXCEEDED');
    }
    // Subsequent lines keep their 2-space indent and semicolon blank line.
    expect(formatSql('select 1; and x', { limits: { maxOutputChars: 18 } })).toBe(
      'SELECT 1;\n\n  AND x',
    );
    expect(codeOf(() => formatSql('select 1; and x', { limits: { maxOutputChars: 17 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
    // Long parenthesized line aborts incrementally instead of buffering unboundedly.
    let parenCaught: { code?: string; details?: Record<string, unknown> } | undefined;
    try {
      formatSql(`(${'x '.repeat(50_000)})`, { limits: { maxOutputChars: 100 } });
    } catch (err) {
      parenCaught = err as { code?: string; details?: Record<string, unknown> };
    }
    expect(parenCaught?.code).toBe('LIMIT_EXCEEDED');
    expect(parenCaught?.details?.outputChars).toBeLessThanOrEqual(105);

    expect(codeOf(() => formatSql(';'.repeat(100), { limits: { maxOutputChars: 50 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
    expect(minifySql('select a from t', { limits: { maxOutputChars: 15 } })).toBe(
      'select a from t',
    );
    expect(codeOf(() => minifySql('select a from t', { limits: { maxOutputChars: 14 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
    // Exact budget when string literals or block comments contain collapsed blank lines.
    expect(formatSql("'a\n\n\nb'", { limits: { maxOutputChars: 6 } })).toBe("'a\n\nb'");
    expect(codeOf(() => formatSql("'a\n\n\nb'", { limits: { maxOutputChars: 5 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
    expect(formatSql('/*\n\n\n*/', { limits: { maxOutputChars: 6 } })).toBe('/*\n\n*/');
    expect(codeOf(() => formatSql('upper', { upper: 'true' as never }))).toBe('INVALID_INPUT');
    expect(codeOf(() => formatSql('select 1', { upper: 'true' as never }))).toBe('INVALID_INPUT');
    expect(codeOf(() => formatSql('select 1', null as never))).toBe('INVALID_INPUT');
    expect(codeOf(() => minifySql('select 1', [] as never))).toBe('INVALID_INPUT');
  });
});
