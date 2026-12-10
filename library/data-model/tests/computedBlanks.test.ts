// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: computedBlanks.test.ts
 * Description:
 *   Tests that computed field evaluation lets an expression handle a blank
 *   input (default, isBlank, blank-skipping function) and still blanks the
 *   result for a blank input the expression does not allow for.
 */

import {recomputeComputedFields} from '../src/derivedFields/computedFields';
import {CompiledUiSpecModel} from '../src/uiSpecification';
import {
  compileComputedExpression,
  ExprType,
} from '../src/uiSpecification/expressions';

const INPUTS = ['a', 'b', 'c', 'd'];
const fieldTypes = new Map<string, ExprType>([
  ...INPUTS.map(id => [id, 'number'] as [string, ExprType]),
  // The parent's field "a", as compileComputedExpressionForForm types it
  ['_PARENT.a', 'number'],
]);

// A one-form spec with four number inputs and one computed field, compiled
// the way compileUiSpecConditionals attaches it.
const specFor = (expression: string): CompiledUiSpecModel => {
  const compiled = compileComputedExpression(expression, fieldTypes, 'number');
  const input = {
    'component-name': 'TextField',
    'type-returned': 'faims-core::Number',
  };
  return {
    fields: {
      ...Object.fromEntries(INPUTS.map(id => [id, input])),
      result: {
        'component-name': 'ComputedNumber',
        'type-returned': 'faims-core::Number',
        expressionFn: compiled.evaluate,
        expressionRefs: compiled.references,
        expressionOptionalRefs: compiled.optionalReferences,
      },
    },
    views: {main: {fields: [...INPUTS, 'result']}},
    viewsets: {form: {views: ['main']}},
  } as unknown as CompiledUiSpecModel;
};

// The computed value, or null when it stays blank.
const result = (expression: string, values: Record<string, unknown>) =>
  recomputeComputedFields({
    values,
    uiSpecification: specFor(expression),
    formId: 'form',
  }).updates.result ?? null;

describe('computed fields with blank inputs', () => {
  it('averages only the answered fields', () => {
    expect(result('avg({a}, {b}, {c}, {d})', {a: 4, c: 6, d: 8})).toBe(6);
  });

  it('treats an empty string as blank', () => {
    expect(result('avg({a}, {b})', {a: 4, b: ''})).toBe(4);
  });

  it('stays blank when every averaged field is blank', () => {
    expect(result('avg({a}, {b})', {})).toBeNull();
  });

  it('uses a default for a blank field', () => {
    expect(result('{a, 0} + {b}', {b: 3})).toBe(3);
  });

  it('uses a default for a parent reference with no parent value', () => {
    expect(result('{_PARENT.a, 1} * {b}', {b: 3})).toBe(3);
  });

  it('evaluates an isBlank check on a blank field', () => {
    expect(result('isBlank({a}) ? 0 : {a} * 2', {})).toBe(0);
  });

  it('stays blank when a field without a default is blank', () => {
    expect(result('{a, 0} + {b}', {a: 1})).toBeNull();
  });

  it('keeps blanking a plain expression with an unused blank branch', () => {
    expect(result('{a} > 0 ? {b} : 1', {a: -1})).toBeNull();
  });
});
