// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: expressionBlanks.test.ts
 * Description:
 *   Tests for blank handling in computed expressions: default values,
 *   isBlank and the blank-skipping functions. A blank field has no entry in
 *   the scope.
 */

import {
  compileComputedExpression,
  ExpressionError,
  ExprType,
  ExprValue,
  extractExpressionReferences,
  scanExpressionReferences,
} from '../src/uiSpecification/expressions';

const fieldTypes = new Map<string, ExprType>([
  ['a', 'number'],
  ['b', 'number'],
  ['c', 'number'],
  ['d', 'number'],
  ['siteCode', 'string'],
  ['isActive', 'boolean'],
]);

const compile = (source: string) =>
  compileComputedExpression(source, fieldTypes);

// Evaluates against the given values; a field left out is blank.
const run = (source: string, values: Record<string, ExprValue> = {}) =>
  compile(source).evaluate(new Map(Object.entries(values)));

describe('blank handling in computed expressions', () => {
  describe('existing behaviour', () => {
    it('blanks the result when a plain reference is blank', () => {
      expect(run('{a} + {b}', {a: 1})).toBeNull();
    });

    it('reports no optional references for a plain expression', () => {
      expect(compile('{a} > 0 ? {b} : 1').optionalReferences).toEqual([]);
    });
  });

  describe('default values', () => {
    it('uses the default when the field is blank', () => {
      expect(run('{a, 0} + {b}', {b: 3})).toBe(3);
      expect(run('{a, -1.5}')).toBe(-1.5);
      expect(run("{siteCode, 'n/a'} & '!'")).toBe('n/a!');
      expect(run('{isActive, false} ? 1 : 2')).toBe(2);
    });

    it('uses the value when the field has one, including zero', () => {
      expect(run('{a, 9} + {b}', {a: 1, b: 3})).toBe(4);
      expect(run('{a, 9}', {a: 0})).toBe(0);
    });

    it('allows spaces around the reference and a comma in a text default', () => {
      expect(run('{ a , 5 }')).toBe(5);
      expect(run("{siteCode, 'a, b'}")).toBe('a, b');
    });

    it('marks the reference optional and still reports it', () => {
      const compiled = compile('{a, 0} + {b}');
      expect(compiled.references).toEqual(['a', 'b']);
      expect(compiled.optionalReferences).toEqual(['a']);
    });

    it('still needs a value where the same field has no default', () => {
      expect(run('{a} + {a, 0}')).toBeNull();
    });

    it('rejects a default that is not a literal of the field type', () => {
      expect(() => compile("{a, 'x'}")).toThrow(/must be a number/);
      expect(() => compile('{a, 1 + 2}')).toThrow(ExpressionError);
      expect(() => compile('{a, }')).toThrow(ExpressionError);
      expect(() => compile('{a, {b}}')).toThrow(ExpressionError);
    });

    it('rejects a default on a constant and a missing field ID', () => {
      expect(() => compile('{_CONSTANT.PI, 3}')).toThrow(/constant/);
      expect(() => compile('{, 3}')).toThrow(/Missing field ID/);
    });
  });

  describe('isBlank', () => {
    it('tests whether a field is blank', () => {
      expect(run('isBlank({a}) ? 0 : {a} * 2')).toBe(0);
      expect(run('isBlank({a}) ? 0 : {a} * 2', {a: 4})).toBe(8);
    });

    it('guards a reference on the right of && and ||', () => {
      expect(run('!isBlank({a}) && {a} > 0 ? 1 : 0')).toBe(0);
      expect(run('isBlank({a}) || {a} > 0 ? 1 : 0')).toBe(1);
      expect(run('!isBlank({a}) && {a} > 0 ? 1 : 0', {a: 2})).toBe(1);
    });

    it('takes exactly one field reference with no default', () => {
      expect(() => compile('isBlank({a} + 1)')).toThrow(/isBlank takes/);
      expect(() => compile('isBlank({a, 0})')).toThrow(/isBlank takes/);
      expect(() => compile('isBlank({a}, {b})')).toThrow(/isBlank takes/);
      expect(() => compile('isBlank()')).toThrow(/isBlank takes/);
    });
  });

  describe('blank-skipping functions', () => {
    it('averages only the values present', () => {
      expect(run('avg({a}, {b}, {c}, {d})', {a: 4, c: 6, d: 8})).toBe(6);
      expect(run('avg({a}, {b}, {c}, {d})', {a: 4, b: 2, c: 6, d: 8})).toBe(5);
    });

    it('counts a blank as zero when the field has a default', () => {
      expect(
        run('avg({a, 0}, {b, 0}, {c, 0}, {d, 0})', {a: 4, c: 6, d: 8})
      ).toBe(4.5);
      expect(run('avg({a, 0}, {b})')).toBe(0);
    });

    it('computes sum, min and max over the values present', () => {
      expect(run('sum({a}, {b}, 10)', {a: 1})).toBe(11);
      expect(run('min({a}, {b}, {c})', {a: 5, c: 2})).toBe(2);
      expect(run('max({a}, {b}, {c})', {a: 5, c: 2})).toBe(5);
    });

    it('is blank when every value is blank', () => {
      expect(run('avg({a}, {b})')).toBeNull();
      expect(run('sum({a}, {b})')).toBeNull();
      expect(run('min({a}, {b})')).toBeNull();
      expect(run('max({a}, {b})')).toBeNull();
    });

    it('counts the values present, of any type', () => {
      expect(run('count({a}, {b}, {siteCode})', {a: 5, siteCode: 'x'})).toBe(2);
      expect(run('count({a}, {b})')).toBe(0);
    });

    it('can be used inside a larger expression', () => {
      expect(run('avg({a}, {b}) * 2 + count({a}, {b})', {b: 3})).toBe(7);
    });

    it('skips only a bare field reference', () => {
      expect(run('avg({a} * 2, {b})', {b: 3})).toBeNull();
    });

    it('marks its field references optional', () => {
      expect(compile('avg({a}, {b} * 2)').optionalReferences).toEqual(['a']);
    });

    it('rejects non-numbers and an empty argument list', () => {
      expect(() => compile('avg({a}, {siteCode})')).toThrow(/requires numbers/);
      expect(() => compile('avg()')).toThrow(/at least one/);
    });
  });

  describe('function calls', () => {
    it('rejects any function not on the list', () => {
      expect(() => compile('sqrt({a})')).toThrow(/Unknown function: sqrt/);
      expect(() => compile('toString({a})')).toThrow(/Unknown function/);
      expect(() => compile('constructor({a})')).toThrow(/Unknown function/);
    });

    it('rejects member access and member calls', () => {
      expect(() => compile('{siteCode}.length')).toThrow(ExpressionError);
      expect(() => compile('Math.max({a})')).toThrow(/Unknown function/);
    });
  });

  describe('reference extraction', () => {
    it('reports the field ID without its default', () => {
      expect(
        extractExpressionReferences(
          "avg({a, 0}, {b}) + {_PARENT.depth, 1} & {siteCode, 'a, b'}"
        )
      ).toEqual(['a', 'b', '_PARENT.depth', 'siteCode']);
    });

    it('keeps the default and the full span on each match', () => {
      expect(scanExpressionReferences('{a, 0}+{b}')).toEqual([
        {ref: 'a', defaultSource: '0', from: 0, to: 6},
        {ref: 'b', from: 7, to: 10},
      ]);
    });
  });
});
