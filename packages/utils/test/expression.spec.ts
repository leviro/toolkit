import { isToolkitError } from '@leviro/toolkit-core';
import { describe, expect, it } from 'vitest';
import { evaluateExpression } from '../src/calculators/expression.js';

function expectExprError(
  expr: string,
  code: string,
  reason: string,
  extraDetails?: Record<string, unknown>,
  options?: Parameters<typeof evaluateExpression>[1],
): void {
  let caught: unknown;
  try {
    evaluateExpression(expr, options);
  } catch (err) {
    caught = err;
  }
  expect(isToolkitError(caught), `expected ToolkitError for ${JSON.stringify(expr)}`).toBe(true);
  if (isToolkitError(caught)) {
    expect(caught.code).toBe(code);
    expect(caught.details?.reason).toBe(reason);
    if (extraDetails) {
      expect(caught.details).toMatchObject(extraDetails);
    }
  }
}

describe('evaluateExpression', () => {
  it('evaluates basic arithmetic and Levix command/AI tool test cases', () => {
    expect(evaluateExpression('1+1')).toEqual({ normalized: '1+1', value: 2 });
    expect(evaluateExpression('2+2')).toEqual({ normalized: '2+2', value: 4 });
    expect(evaluateExpression('6*7')).toEqual({ normalized: '6*7', value: 42 });
    expect(evaluateExpression('2^10')).toEqual({ normalized: '2^10', value: 1024 });
    expect(evaluateExpression('2 ** 10')).toEqual({ normalized: '2 ^ 10', value: 1024 });
    expect(evaluateExpression('10 - 3 - 2').value).toBe(5);
    expect(evaluateExpression('20 / 4 / 2').value).toBe(2.5);
    expect(evaluateExpression('10 % 3').value).toBe(1);
    expect(evaluateExpression('-(3 + 4) * +2').value).toBe(-14);
  });

  it('respects operator precedence and right-associative exponentiation', () => {
    expect(evaluateExpression('2 + 3 * 4').value).toBe(14);
    expect(evaluateExpression('(2 + 3) * 4').value).toBe(20);
    expect(evaluateExpression('2^3^2').value).toBe(512);
    expect(evaluateExpression('-2^2').value).toBe(-4);
    expect(evaluateExpression('(-2)^2').value).toBe(4);
    expect(evaluateExpression('2^-3').value).toBe(0.125);
    expect(evaluateExpression('3!^2').value).toBe(36);
  });

  it('supports implicit multiplication and scientific notation', () => {
    expect(evaluateExpression('2(3+4)').value).toBe(14);
    expect(evaluateExpression('(2+1)(3+4)').value).toBe(21);
    expect(evaluateExpression('3pi').value).toBeCloseTo(3 * Math.PI, 12);
    expect(evaluateExpression('2sqrt(9)').value).toBe(6);
    expect(evaluateExpression('1e5').value).toBe(100_000);
    expect(evaluateExpression('2.5e-3').value).toBe(0.0025);
    expect(evaluateExpression('2e+3').value).toBe(2000);
    // `2e` without exponent digits is implicit multiplication with constant `e`
    expect(evaluateExpression('2e').value).toBeCloseTo(2 * Math.E, 12);
  });

  it('handles Arabic-Indic/Persian digits, decimal separator, calculator symbols, and thousands commas', () => {
    expect(evaluateExpression('٢ + ٣')).toEqual({ normalized: '2 + 3', value: 5 });
    expect(evaluateExpression('۱۲٫۵ × ۲')).toEqual({ normalized: '12.5 * 2', value: 25 });
    expect(evaluateExpression('١٠ ÷ ٢')).toEqual({ normalized: '10 / 2', value: 5 });
    expect(evaluateExpression('10 ➗ 2 − 1')).toEqual({ normalized: '10 / 2 - 1', value: 4 });
    expect(evaluateExpression('3 x 4 + 5 X 6')).toEqual({ normalized: '3*4 + 5*6', value: 42 });
    expect(evaluateExpression('3✕4 + 2✖5')).toEqual({ normalized: '3*4 + 2*5', value: 22 });
    expect(evaluateExpression('10 – 3 — 2')).toEqual({ normalized: '10 - 3 - 2', value: 5 });
    expect(evaluateExpression('1,000 + 2,500')).toEqual({
      normalized: '1000 + 2500',
      value: 3500,
    });
    expect(evaluateExpression('1,000,000 / 1,000').value).toBe(1000);
    // Function argument commas with spaces stay intact
    expect(evaluateExpression('max(3, 900)').value).toBe(900);
  });

  it('handles percentage rules (postfix %, Arabic من, English of, and infix modulo)', () => {
    expect(evaluateExpression('15%').value).toBe(0.15);
    expect(evaluateExpression('50% + 25%').value).toBe(0.75);
    expect(evaluateExpression('50% * 200').value).toBe(100);
    expect(evaluateExpression('20% من 300')).toEqual({ normalized: '(20/100)*300', value: 60 });
    expect(evaluateExpression('20% of 300')).toEqual({ normalized: '(20/100)*300', value: 60 });
    expect(evaluateExpression('٢٠% من ٣٠٠')).toEqual({ normalized: '(20/100)*300', value: 60 });
    expect(evaluateExpression('12.5% OF 80').value).toBe(10);
    // Infix modulo when followed by a value
    expect(evaluateExpression('20 % 6').value).toBe(2);
    expect(evaluateExpression('20%(3+3)').value).toBe(2);
  });

  it('handles postfix factorial and fact()', () => {
    expect(evaluateExpression('0!').value).toBe(1);
    expect(evaluateExpression('5!').value).toBe(120);
    expect(evaluateExpression('fact(6)').value).toBe(720);
    expect(evaluateExpression('171!').value).toBe(Number.POSITIVE_INFINITY);
  });

  it('supports every constant and whitelisted function', () => {
    expect(evaluateExpression('pi').value).toBe(Math.PI);
    expect(evaluateExpression('π').value).toBe(Math.PI);
    expect(evaluateExpression('PI').value).toBe(Math.PI);
    expect(evaluateExpression('e').value).toBe(Math.E);
    expect(evaluateExpression('tau').value).toBe(Math.PI * 2);

    expect(evaluateExpression('sqrt(81)').value).toBe(9);
    expect(evaluateExpression('cbrt(27)').value).toBe(3);
    expect(evaluateExpression('abs(-7)').value).toBe(7);
    expect(evaluateExpression('round(2.6)').value).toBe(3);
    expect(evaluateExpression('floor(2.9)').value).toBe(2);
    expect(evaluateExpression('ceil(2.1)').value).toBe(3);
    expect(evaluateExpression('sign(-5)').value).toBe(-1);
    expect(evaluateExpression('ln(e)').value).toBeCloseTo(1, 12);
    expect(evaluateExpression('log(1000)').value).toBeCloseTo(3, 12);
    expect(evaluateExpression('log2(8)').value).toBe(3);
    expect(evaluateExpression('exp(0)').value).toBe(1);
    expect(evaluateExpression('sin(pi/2)').value).toBeCloseTo(1, 12);
    expect(evaluateExpression('cos(0)').value).toBe(1);
    expect(evaluateExpression('tan(0)').value).toBe(0);
    expect(evaluateExpression('asin(1)').value).toBeCloseTo(Math.PI / 2, 12);
    expect(evaluateExpression('acos(1)').value).toBe(0);
    expect(evaluateExpression('atan(0)').value).toBe(0);
    expect(evaluateExpression('sind(30)').value).toBeCloseTo(0.5, 12);
    expect(evaluateExpression('cosd(60)').value).toBeCloseTo(0.5, 12);
    expect(evaluateExpression('tand(45)').value).toBeCloseTo(1, 12);
    expect(evaluateExpression('deg(pi)').value).toBeCloseTo(180, 12);
    expect(evaluateExpression('rad(180)').value).toBeCloseTo(Math.PI, 12);
    expect(evaluateExpression('pow(2, 8)').value).toBe(256);
    expect(evaluateExpression('root(16, 4)').value).toBe(2);
    expect(evaluateExpression('root(-8, 3)').value).toBeCloseTo(-2, 12);
    expect(evaluateExpression('hypot(3, 4)').value).toBe(5);
    expect(evaluateExpression('min(5, 2, 9)').value).toBe(2);
    expect(evaluateExpression('max(5, 2, 9)').value).toBe(9);
    expect(evaluateExpression('avg(2, 4, 6)').value).toBe(4);
    expect(evaluateExpression('sum(1, 2, 3, 4)').value).toBe(10);
  });

  it('throws structured ToolkitError for every failure mode', () => {
    expectExprError('', 'INVALID_INPUT', 'empty_expression');
    expectExprError('   ', 'INVALID_INPUT', 'empty_expression');
    expectExprError(`${'1+'.repeat(160)}1`, 'LIMIT_EXCEEDED', 'expression_too_long', {
      maxLength: 300,
    });
    expectExprError('1.2.3', 'MALFORMED_INPUT', 'invalid_number', { raw: '1.2.3' });
    expectExprError('1e999', 'MALFORMED_INPUT', 'invalid_number', { raw: '1e999' });
    expectExprError('2 $ 3', 'MALFORMED_INPUT', 'unknown_symbol', { char: '$' });
    expectExprError('1/0', 'INVALID_INPUT', 'division_by_zero');
    expectExprError('5 % 0', 'INVALID_INPUT', 'modulo_by_zero');
    expectExprError('2.5!', 'INVALID_INPUT', 'factorial_non_integer', { value: 2.5 });
    expectExprError('fact(-3)', 'INVALID_INPUT', 'factorial_negative', { value: -3 });
    expectExprError('2 +', 'MALFORMED_INPUT', 'unexpected_end');
    expectExprError('(1 + 2', 'MALFORMED_INPUT', 'unclosed_parenthesis');
    expectExprError('sin 30', 'MALFORMED_INPUT', 'missing_function_parentheses', { name: 'sin' });
    expectExprError('sin(30', 'MALFORMED_INPUT', 'unclosed_function_parenthesis', { name: 'sin' });
    expectExprError('pow(2)', 'INVALID_INPUT', 'function_arity', {
      name: 'pow',
      expected: 2,
      actual: 1,
    });
    expectExprError('min()', 'INVALID_INPUT', 'function_no_arguments', { name: 'min' });
    expectExprError('foo + 1', 'MALFORMED_INPUT', 'unknown_identifier', { name: 'foo' });
    expectExprError('* 2', 'MALFORMED_INPUT', 'unexpected_token', { symbol: '*' });
    expectExprError('1, 2', 'MALFORMED_INPUT', 'trailing_tokens', { symbol: ',' });
    expectExprError('sqrt(-1)', 'INVALID_INPUT', 'invalid_result');
    expectExprError('root(-16, 2)', 'INVALID_INPUT', 'invalid_result');
  });

  it('rejects Object.prototype names safely (no prototype lookup or eval)', () => {
    expectExprError('constructor', 'MALFORMED_INPUT', 'unknown_identifier', {
      name: 'constructor',
    });
    expectExprError('constructor()', 'MALFORMED_INPUT', 'unknown_identifier', {
      name: 'constructor',
    });
    expectExprError('toString', 'MALFORMED_INPUT', 'unknown_identifier', { name: 'tostring' });
    expectExprError('__proto__', 'MALFORMED_INPUT', 'unknown_identifier', { name: '__proto__' });
  });

  it('validates input types and options', () => {
    expect(() => evaluateExpression(123 as never)).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => evaluateExpression('1+1', null as never)).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => evaluateExpression('1+1', { maxLength: 0 })).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => evaluateExpression('1+1', { maxDepth: -1 })).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expectExprError(
      '((((1))))',
      'LIMIT_EXCEEDED',
      'nesting_too_deep',
      { maxDepth: 2 },
      { maxDepth: 2 },
    );
  });
});
