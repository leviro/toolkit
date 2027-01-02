/**
 * Safe recursive-descent math expression evaluator (zero `eval()`).
 *
 * Supports `+ - * / % ^` (`**`), parentheses, unary `+`/`-`, implicit
 * multiplication (`2(3+4)`, `3pi`, `2sqrt(9)`), postfix factorial (`5!`),
 * postfix percentage (`15%`), `20% of 300` / `20% من 300`, Arabic-Indic
 * (`٠-٩`) and Persian (`۰-۹`) digits, Arabic decimal separator (`٫`),
 * calculator symbols (`×`, `÷`, `−`), thousands separators, scientific
 * notation, constants (`pi`, `π`, `e`, `tau`), and whitelisted math functions.
 *
 * Every failure throws `ToolkitError` with a stable `code` and a structured
 * `details.reason` (plus token/name/arity metadata) so callers can render
 * localized error messages without parsing English prose.
 */
import { ToolkitError } from '@leviro/toolkit-core';
import { assertOptionsObject } from '../options.js';

export const DEFAULT_MAX_EXPRESSION_LENGTH = 300;
export const DEFAULT_MAX_EXPRESSION_DEPTH = 256;

export interface EvaluateExpressionOptions {
  /** Maximum length of the normalized expression (UTF-16 units). Default `300`. */
  maxLength?: number;
  /** Maximum recursion depth for nested subexpressions. Default `256`. */
  maxDepth?: number;
}

export interface ExpressionResult {
  /** Normalized ASCII expression that was parsed and evaluated. */
  normalized: string;
  /** Computed numeric result (may be `Infinity` or `-Infinity`, never `NaN`). */
  value: number;
}

export type ExpressionErrorReason =
  | 'empty_expression'
  | 'expression_too_long'
  | 'nesting_too_deep'
  | 'invalid_number'
  | 'unknown_symbol'
  | 'division_by_zero'
  | 'modulo_by_zero'
  | 'factorial_non_integer'
  | 'factorial_negative'
  | 'unexpected_end'
  | 'unclosed_parenthesis'
  | 'missing_function_parentheses'
  | 'unclosed_function_parenthesis'
  | 'function_arity'
  | 'function_no_arguments'
  | 'unknown_identifier'
  | 'unexpected_token'
  | 'trailing_tokens'
  | 'invalid_result';

const CONSTANTS: Readonly<Record<string, number>> = {
  pi: Math.PI,
  π: Math.PI,
  e: Math.E,
  tau: Math.PI * 2,
};

const DEG = Math.PI / 180;

interface FunctionSpec {
  arity: number;
  fn: (...args: number[]) => number;
}

function factorial(n: number): number {
  if (!Number.isInteger(n)) {
    throw new ToolkitError('INVALID_INPUT', 'Factorial requires a whole number.', {
      details: { reason: 'factorial_non_integer' satisfies ExpressionErrorReason, value: n },
    });
  }
  if (n < 0) {
    throw new ToolkitError('INVALID_INPUT', 'Factorial requires a non-negative integer.', {
      details: { reason: 'factorial_negative' satisfies ExpressionErrorReason, value: n },
    });
  }
  if (n > 170) return Number.POSITIVE_INFINITY;
  let result = 1;
  for (let i = 2; i <= n; i++) result *= i;
  return result;
}

const FUNCTIONS: Readonly<Record<string, FunctionSpec>> = {
  sqrt: { arity: 1, fn: Math.sqrt },
  cbrt: { arity: 1, fn: Math.cbrt },
  abs: { arity: 1, fn: Math.abs },
  round: { arity: 1, fn: Math.round },
  floor: { arity: 1, fn: Math.floor },
  ceil: { arity: 1, fn: Math.ceil },
  sign: { arity: 1, fn: Math.sign },
  ln: { arity: 1, fn: Math.log },
  log: { arity: 1, fn: Math.log10 },
  log2: { arity: 1, fn: Math.log2 },
  exp: { arity: 1, fn: Math.exp },
  sin: { arity: 1, fn: Math.sin },
  cos: { arity: 1, fn: Math.cos },
  tan: { arity: 1, fn: Math.tan },
  asin: { arity: 1, fn: Math.asin },
  acos: { arity: 1, fn: Math.acos },
  atan: { arity: 1, fn: Math.atan },
  // Degree variants — nobody types sin(rad(30)) in a chat.
  sind: { arity: 1, fn: (x) => Math.sin(x * DEG) },
  cosd: { arity: 1, fn: (x) => Math.cos(x * DEG) },
  tand: { arity: 1, fn: (x) => Math.tan(x * DEG) },
  deg: { arity: 1, fn: (x) => x / DEG },
  rad: { arity: 1, fn: (x) => x * DEG },
  fact: { arity: 1, fn: (x) => factorial(x) },
  pow: { arity: 2, fn: Math.pow },
  root: {
    arity: 2,
    fn: (x, n) => (n % 2 === 0 || x >= 0 ? x ** (1 / n) : -((-x) ** (1 / n))),
  },
  hypot: { arity: -1, fn: (...a) => Math.hypot(...a) },
  min: { arity: -1, fn: (...a) => Math.min(...a) },
  max: { arity: -1, fn: (...a) => Math.max(...a) },
  avg: { arity: -1, fn: (...a) => a.reduce((s, x) => s + x, 0) / a.length },
  sum: { arity: -1, fn: (...a) => a.reduce((s, x) => s + x, 0) },
};

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

function normalize(input: string): string {
  let text = input;

  // Arabic-Indic / Persian digits -> ASCII
  text = text.replace(/[٠-٩]/g, (d) => String(ARABIC_DIGITS.indexOf(d)));
  text = text.replace(/[۰-۹]/g, (d) => String(PERSIAN_DIGITS.indexOf(d)));

  // Arabic decimal separator + symbols pasted from calculators
  text = text
    .replace(/٫/g, '.')
    .replace(/\*\*/g, '^')
    .replace(/[×✕✖]/g, '*')
    .replace(/[÷➗]/g, '/')
    .replace(/[−–—]/g, '-')
    .replace(/(\d)\s*[xX]\s*(\d)/g, '$1*$2')
    // Thousands separators only — a comma between function arguments stays put.
    .replace(/(?<=\d),(?=\d{3}(?!\d))/g, '');

  // «20% من 300» / «20% of 300» -> (20/100)*300, so % stays modulo elsewhere.
  text = text.replace(
    /(\d+(?:\.\d+)?)\s*%\s*(?:of|من)\s*/gi,
    (_, value: string) => `(${value}/100)*`,
  );

  return text.trim();
}

type Token = { type: 'num'; value: number } | { type: 'ident'; value: string } | { type: string };

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  while (i < text.length) {
    const char = text[i]!;

    if (/\s/.test(char)) {
      i++;
      continue;
    }

    if (/[0-9.]/.test(char)) {
      let raw = '';
      while (i < text.length && /[0-9.]/.test(text[i]!)) raw += text[i++]!;
      // Scientific notation: 1e5, 2.5e-3 (leaves `2e` as implicit multiplication `2 * e`)
      const signed = /[+-]/.test(text[i + 1] ?? '');
      const exponentDigit = signed ? text[i + 2] : text[i + 1];
      if (/[eE]/.test(text[i] ?? '') && /[0-9]/.test(exponentDigit ?? '')) {
        raw += text[i++]!;
        if (signed) raw += text[i++]!;
        while (i < text.length && /[0-9]/.test(text[i]!)) raw += text[i++]!;
      }
      const value = Number(raw);
      if (!Number.isFinite(value)) {
        throw new ToolkitError('MALFORMED_INPUT', `Invalid number: ${raw}.`, {
          details: { reason: 'invalid_number' satisfies ExpressionErrorReason, raw },
        });
      }
      tokens.push({ type: 'num', value });
      continue;
    }

    if (/[a-zA-Zπ_]/.test(char)) {
      let name = '';
      while (i < text.length && /[a-zA-Z0-9π_]/.test(text[i]!)) name += text[i++]!;
      tokens.push({ type: 'ident', value: name.toLowerCase() });
      continue;
    }

    if ('+-*/%^()!,'.includes(char)) {
      tokens.push({ type: char });
      i++;
      continue;
    }

    throw new ToolkitError('MALFORMED_INPUT', `Unknown symbol: ${char}.`, {
      details: { reason: 'unknown_symbol' satisfies ExpressionErrorReason, char },
    });
  }

  return tokens;
}

function parse(tokens: Token[], maxDepth: number): number {
  let pos = 0;
  let depth = 0;

  const enter = (): void => {
    depth += 1;
    if (depth > maxDepth) {
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `Expression nesting exceeds maximum depth of ${maxDepth}.`,
        {
          details: {
            reason: 'nesting_too_deep' satisfies ExpressionErrorReason,
            maxDepth,
          },
        },
      );
    }
  };
  const leave = (): void => {
    depth -= 1;
  };

  const peek = (offset = 0): Token | undefined => tokens[pos + offset];
  const eat = (type: string): Token | null => {
    if (peek()?.type !== type) return null;
    return tokens[pos++]!;
  };
  const expect = (type: string, message: string, details: Record<string, unknown>): Token => {
    const token = eat(type);
    if (!token) {
      throw new ToolkitError('MALFORMED_INPUT', message, { details });
    }
    return token;
  };

  // A token that can start a value — used for implicit multiplication and `%` disambiguation.
  const startsValue = (token: Token | undefined): boolean =>
    Boolean(token && (token.type === 'num' || token.type === 'ident' || token.type === '('));

  function parseExpression(): number {
    let left = parseTerm();
    for (;;) {
      if (eat('+')) left += parseTerm();
      else if (eat('-')) left -= parseTerm();
      else return left;
    }
  }

  function parseTerm(): number {
    let left = parseUnary();
    for (;;) {
      if (eat('*')) {
        left *= parseUnary();
      } else if (eat('/')) {
        const right = parseUnary();
        if (right === 0) {
          throw new ToolkitError('INVALID_INPUT', 'Division by zero.', {
            details: { reason: 'division_by_zero' satisfies ExpressionErrorReason },
          });
        }
        left /= right;
      } else if (peek()?.type === '%' && startsValue(peek(1))) {
        // Infix `%` is modulo; postfix «15%» is handled in parsePostfix.
        pos++;
        const right = parseUnary();
        if (right === 0) {
          throw new ToolkitError('INVALID_INPUT', 'Modulo by zero.', {
            details: { reason: 'modulo_by_zero' satisfies ExpressionErrorReason },
          });
        }
        left %= right;
      } else if (startsValue(peek())) {
        // Implicit multiplication: 2(3+4), 3pi, 2sqrt(9)
        left *= parseUnary();
      } else {
        return left;
      }
    }
  }

  function parseUnary(): number {
    if (eat('-')) {
      enter();
      try {
        return -parseUnary();
      } finally {
        leave();
      }
    }
    if (eat('+')) {
      enter();
      try {
        return parseUnary();
      } finally {
        leave();
      }
    }
    return parsePower();
  }

  function parsePower(): number {
    const base = parsePostfix();
    if (eat('^')) {
      enter();
      try {
        return base ** parseUnary(); // right-associative
      } finally {
        leave();
      }
    }
    return base;
  }

  function parsePostfix(): number {
    let value = parsePrimary();
    for (;;) {
      if (eat('!')) {
        value = factorial(value);
      } else if (peek()?.type === '%' && !startsValue(peek(1))) {
        pos++;
        value /= 100;
      } else {
        return value;
      }
    }
  }

  function parsePrimary(): number {
    const token = peek();
    if (!token) {
      throw new ToolkitError('MALFORMED_INPUT', 'Unexpected end of expression.', {
        details: { reason: 'unexpected_end' satisfies ExpressionErrorReason },
      });
    }

    if (eat('(')) {
      enter();
      try {
        const value = parseExpression();
        expect(')', 'Unclosed parenthesis.', {
          reason: 'unclosed_parenthesis' satisfies ExpressionErrorReason,
        });
        return value;
      } finally {
        leave();
      }
    }

    if (token.type === 'num') {
      pos++;
      return (token as { type: 'num'; value: number }).value;
    }

    if (token.type === 'ident') {
      pos++;
      const name = (token as { type: 'ident'; value: string }).value;

      if (Object.hasOwn(FUNCTIONS, name)) {
        const spec = FUNCTIONS[name]!;
        expect('(', `Function "${name}" requires parentheses.`, {
          reason: 'missing_function_parentheses' satisfies ExpressionErrorReason,
          name,
        });
        enter();
        try {
          const args: number[] = [];
          if (peek()?.type !== ')') {
            args.push(parseExpression());
            while (eat(',')) args.push(parseExpression());
          }
          expect(')', `Unclosed parenthesis in call to "${name}".`, {
            reason: 'unclosed_function_parenthesis' satisfies ExpressionErrorReason,
            name,
          });
          if (spec.arity !== -1 && args.length !== spec.arity) {
            throw new ToolkitError(
              'INVALID_INPUT',
              `Function "${name}" expects ${spec.arity} argument(s), got ${args.length}.`,
              {
                details: {
                  reason: 'function_arity' satisfies ExpressionErrorReason,
                  name,
                  expected: spec.arity,
                  actual: args.length,
                },
              },
            );
          }
          if (!args.length) {
            throw new ToolkitError(
              'INVALID_INPUT',
              `Function "${name}" requires at least one argument.`,
              {
                details: {
                  reason: 'function_no_arguments' satisfies ExpressionErrorReason,
                  name,
                },
              },
            );
          }
          return spec.fn(...args);
        } finally {
          leave();
        }
      }

      if (Object.hasOwn(CONSTANTS, name)) return CONSTANTS[name]!;

      throw new ToolkitError('MALFORMED_INPUT', `Unknown identifier: "${name}".`, {
        details: { reason: 'unknown_identifier' satisfies ExpressionErrorReason, name },
      });
    }

    throw new ToolkitError('MALFORMED_INPUT', `Unexpected token: "${token.type}".`, {
      details: {
        reason: 'unexpected_token' satisfies ExpressionErrorReason,
        symbol: token.type,
      },
    });
  }

  const result = parseExpression();
  if (pos < tokens.length) {
    throw new ToolkitError('MALFORMED_INPUT', 'Unexpected trailing content in expression.', {
      details: {
        reason: 'trailing_tokens' satisfies ExpressionErrorReason,
        symbol: tokens[pos]!.type,
      },
    });
  }
  return result;
}

function positiveSafeInt(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `evaluateExpression: ${name} must be a positive safe integer.`,
      { details: { [name]: value } },
    );
  }
  return value;
}

/**
 * Evaluate a mathematical expression without `eval()`.
 *
 * Returns `{ normalized, value }` where `normalized` is the canonical ASCII
 * expression after digit/symbol/percentage normalization.
 */
export function evaluateExpression(
  expression: string,
  options?: EvaluateExpressionOptions,
): ExpressionResult {
  if (typeof expression !== 'string') {
    throw new ToolkitError('INVALID_INPUT', 'evaluateExpression: expression must be a string.', {
      details: { type: typeof expression },
    });
  }
  assertOptionsObject(options, 'evaluateExpression');
  const maxLength =
    options?.maxLength === undefined
      ? DEFAULT_MAX_EXPRESSION_LENGTH
      : positiveSafeInt(options.maxLength, 'maxLength');
  const maxDepth =
    options?.maxDepth === undefined
      ? DEFAULT_MAX_EXPRESSION_DEPTH
      : positiveSafeInt(options.maxDepth, 'maxDepth');

  const normalized = normalize(expression);
  if (!normalized) {
    throw new ToolkitError('INVALID_INPUT', 'Expression is empty.', {
      details: { reason: 'empty_expression' satisfies ExpressionErrorReason },
    });
  }
  if (normalized.length > maxLength) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `Expression length ${normalized.length} exceeds the limit of ${maxLength} characters.`,
      {
        details: {
          reason: 'expression_too_long' satisfies ExpressionErrorReason,
          length: normalized.length,
          maxLength,
        },
      },
    );
  }

  const value = parse(tokenize(normalized), maxDepth);
  if (typeof value !== 'number' || Number.isNaN(value)) {
    throw new ToolkitError('INVALID_INPUT', 'Expression evaluated to an invalid result.', {
      details: { reason: 'invalid_result' satisfies ExpressionErrorReason },
    });
  }
  return { normalized, value };
}
