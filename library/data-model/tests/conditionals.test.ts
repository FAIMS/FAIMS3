// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: branchingLogic.test.tsx
 */

import {
  compileExpression,
  getConditionOperatorMeta,
  getDependantFields,
  isFreeformConditionOperator,
  isGroupConditionOperator,
  isMultiValueConditionOperator,
  isStringArray,
} from '../src/uiSpecification/conditionals';

describe('get dependant fields', () => {
  it('finds dependant fields in a nested expression', () => {
    const expr = {
      operator: 'and',
      conditions: [
        {
          operator: 'or',
          conditions: [
            {operator: 'equal', field: 'x', value: 'A'},
            {operator: 'equal', field: 'x', value: 'B'},
          ],
        },
        {
          operator: 'or',
          conditions: [
            {operator: 'less', field: 'y', value: 10},
            {operator: 'greater', field: 'y', value: 100},
            {operator: 'contains', field: 'z', value: 'test'},
          ],
        },
      ],
    };
    const fields = getDependantFields(expr);
    expect(fields).toEqual(new Set(['x', 'y', 'z']));
  });
});

describe('compiling expressions', () => {
  it('compiles undefined to a fn returning true', () => {
    const fn = compileExpression(undefined);
    expect(fn({foo: 12})).toBe(true);
  });

  it('compiles an equal expression', () => {
    const expr = {
      operator: 'equal',
      field: 'surveyArea',
      value: 'Zone Alpha; ',
    };
    const fn = compileExpression(expr);
    expect(fn({surveyArea: 'Zone Alpha; '})).toBe(true);
    expect(fn({surveyArea: 'Zone Beta; '})).toBe(false);
  });

  it('compiles a not-equal expression', () => {
    const expr = {
      operator: 'not-equal',
      field: 'surveyArea',
      value: 'Zone Alpha; ',
    };
    const fn = compileExpression(expr);
    expect(fn({surveyArea: 'Zone Alpha; '})).toBe(false);
    expect(fn({surveyArea: 'Zone Beta; '})).toBe(true);
  });

  it.each([
    // numbers match their numeric string form, in either direction
    [90, 90, true],
    ['90', 90, true],
    ['90.0', 90, true],
    [90, '90', true],
    ['91', 90, false],
    // but blank, null, boolean and non-numeric values never match a number
    ['', 0, false],
    [' ', 0, false],
    [0, '', false],
    [0, null, false],
    [0, false, false],
    ['abc', 90, false],
    // two strings are still compared exactly
    ['90.0', '90', false],
  ])(
    'equality of condition value %j and field value %j is %s',
    (value, fieldValue, expected) => {
      const equal = compileExpression({operator: 'equal', field: 'n', value});
      const notEqual = compileExpression({
        operator: 'not-equal',
        field: 'n',
        value,
      });
      expect(equal({n: fieldValue})).toBe(expected);
      expect(notEqual({n: fieldValue})).toBe(!expected);
    }
  );

  it('compiles a string-contains expression', () => {
    const expr = {
      operator: 'string-contains',
      field: 'surveyArea',
      value: 'fox',
    };
    const fn = compileExpression(expr);
    expect(fn({surveyArea: 'The quick brown fox'})).toBe(true);
    expect(fn({surveyArea: 'Axminster; '})).toBe(false);
    expect(fn({surveyArea: 'fox'})).toBe(true);
    // should not crash for non-strings
    expect(fn({surveyArea: 123})).toBe(false);
    // object with an includes property should not crash
    expect(fn({includes: 'fox'})).toBe(false);
  });

  it('compiles a string-does-not-contain expression', () => {
    const expr = {
      operator: 'string-does-not-contain',
      field: 'surveyArea',
      value: 'fox',
    };
    const fn = compileExpression(expr);
    expect(fn({surveyArea: 'The quick brown fox'})).toBe(false);
    expect(fn({surveyArea: 'Axminster; '})).toBe(true);
    expect(fn({surveyArea: 'fox'})).toBe(false);
    // should not crash for non-strings
    expect(fn({surveyArea: 123})).toBe(false);
    // object with an includes property should not crash
    expect(fn({includes: 'fox'})).toBe(false);
  });

  it('compiles a regex expression', () => {
    const expr = {
      operator: 'regex',
      field: 'surveyArea',
      value: 'A.*;',
    };
    const fn = compileExpression(expr);
    expect(fn({surveyArea: 'Zone Alpha; '})).toBe(true);
    expect(fn({surveyArea: 'Axminster; '})).toBe(true);
    expect(fn({surveyArea: 'Zone Beta; '})).toBe(false);
    // should not crash for non-strings
    expect(fn({surveyArea: 123})).toBe(false);
    // object with an includes property should not crash
    expect(fn({includes: 'fox'})).toBe(false);
  });

  it('compiles an greater expression', () => {
    const expr = {
      operator: 'greater',
      field: 'price',
      value: 100,
    };
    const fn = compileExpression(expr);
    expect(fn({price: 200})).toBe(true);
    expect(fn({price: 50})).toBe(false);
  });

  it('compiles an greater-equal expression', () => {
    const expr = {
      operator: 'greater-equal',
      field: 'price',
      value: 100,
    };
    const fn = compileExpression(expr);
    expect(fn({price: 100})).toBe(true);
    expect(fn({price: 200})).toBe(true);
    expect(fn({price: 50})).toBe(false);
  });

  it('compiles a less expression', () => {
    const expr = {
      operator: 'less',
      field: 'price',
      value: 100,
    };
    const fn = compileExpression(expr);
    expect(fn({price: 200})).toBe(false);
    expect(fn({price: 50})).toBe(true);
  });

  it('compiles an less-equal expression', () => {
    const expr = {
      operator: 'less-equal',
      field: 'price',
      value: 100,
    };
    const fn = compileExpression(expr);
    expect(fn({price: 100})).toBe(true);
    expect(fn({price: 200})).toBe(false);
    expect(fn({price: 50})).toBe(true);
  });

  it('compiles an or expression', () => {
    const expr = {
      operator: 'or',
      conditions: [
        {operator: 'equal', field: 'surveyArea', value: 'Zone Alpha; '},
        {operator: 'greater', field: 'price', value: 100},
      ],
    };
    const fn = compileExpression(expr);
    expect(fn({surveyArea: 'Zone Alpha; ', price: 10})).toBe(true);
    expect(fn({surveyArea: 'Zone Beta; ', price: 200})).toBe(true);
    expect(fn({surveyArea: 'Zone Alpha; ', price: 200})).toBe(true);
    expect(fn({surveyArea: 'Zone Beta; ', price: 10})).toBe(false);
  });

  it('compiles an and expression', () => {
    const expr = {
      operator: 'and',
      conditions: [
        {operator: 'equal', field: 'surveyArea', value: 'Zone Alpha; '},
        {operator: 'less', field: 'price', value: 100},
      ],
    };
    const fn = compileExpression(expr);
    expect(fn({surveyArea: 'Zone Alpha; ', price: 10})).toBe(true);
    expect(fn({surveyArea: 'Zone Beta; ', price: 200})).toBe(false);
    expect(fn({surveyArea: 'Zone Alpha; ', price: 200})).toBe(false);
    expect(fn({surveyArea: 'Zone Beta; ', price: 10})).toBe(false);
  });

  it('compiles a complex embedded expression', () => {
    // (x=A or x=B) and (y<10 or y>100)
    const expr = {
      operator: 'and',
      conditions: [
        {
          operator: 'or',
          conditions: [
            {operator: 'equal', field: 'x', value: 'A'},
            {operator: 'equal', field: 'x', value: 'B'},
          ],
        },
        {
          operator: 'or',
          conditions: [
            {operator: 'less', field: 'y', value: 10},
            {operator: 'greater', field: 'y', value: 100},
          ],
        },
      ],
    };
    const fn = compileExpression(expr);
    expect(fn({x: 'A', y: 200})).toBe(true);
    expect(fn({x: 'B', y: 200})).toBe(true);
    expect(fn({x: 'A', y: 2})).toBe(true);
    expect(fn({x: 'B', y: 2})).toBe(true);
    expect(fn({x: 'C', y: 200})).toBe(false);
    expect(fn({x: 'A', y: 50})).toBe(false);
  });

  it('throws an error for an invalid expression', () => {
    const expr = {
      operator: 'unknown-operator',
      field: 'price',
      value: 100,
    };
    expect(() => compileExpression(expr)).toThrowError(
      /^Unknown operator unknown-operator in conditional expression$/
    );
  });

  it('behaves when a value is not present', () => {
    // when the values passed in are missing the target value
    // we just return false
    const expr = {
      operator: 'equal',
      field: 'surveyArea',
      value: 'Zone Alpha; ',
    };
    const fn = compileExpression(expr);
    expect(fn({price: 100})).toBe(false);
  });

  it('not-equal is true when a value is not present', () => {
    // when the values passed in are missing the target value
    // we return true for the not-equal comparator
    const expr = {
      operator: 'not-equal',
      field: 'surveyArea',
      value: 'Zone Alpha; ',
    };
    const fn = compileExpression(expr);
    expect(fn({price: 100})).toBe(true);
  });

  it('compiles a contains expression', () => {
    const expr = {
      operator: 'contains',
      field: 'tags',
      value: 'urgent',
    };
    const fn = compileExpression(expr);
    expect(fn({tags: ['urgent', 'important']})).toBe(true);
    expect(fn({tags: ['important']})).toBe(false);
    expect(fn({tags: []})).toBe(false);
    expect(fn({other: ['urgent']})).toBe(false);
  });

  it('compiles a does-not-contain expression', () => {
    const expr = {
      operator: 'does-not-contain',
      field: 'tags',
      value: 'urgent',
    };
    const fn = compileExpression(expr);
    expect(fn({tags: ['urgent', 'important']})).toBe(false);
    expect(fn({tags: ['important']})).toBe(true);
    expect(fn({tags: []})).toBe(true);
    expect(fn({other: ['urgent']})).toBe(false);
  });

  it('compiles a contains-regex expression', () => {
    const expr = {
      operator: 'contains-regex',
      field: 'tags',
      value: '^urg.*$',
    };
    const fn = compileExpression(expr);
    expect(fn({tags: ['urgent', 'important']})).toBe(true);
    expect(fn({tags: ['urge']})).toBe(true);
    expect(fn({tags: ['important']})).toBe(false);
    expect(fn({other: ['urgent']})).toBe(false);
  });

  it('compiles a does-not-contain-regex expression', () => {
    const expr = {
      operator: 'does-not-contain-regex',
      field: 'tags',
      value: '^urg.*$',
    };
    const fn = compileExpression(expr);
    expect(fn({tags: ['urgent', 'important']})).toBe(false);
    expect(fn({tags: ['important']})).toBe(true);
    expect(fn({tags: []})).toBe(true);
    expect(fn({other: ['urgent']})).toBe(false);
  });

  it('handles whitespace in contains expression', () => {
    const expr = {
      operator: 'contains',
      field: 'tags',
      value: 'urgent',
    };
    const fn = compileExpression(expr);
    // Can strip white space from search param AND
    expect(fn({tags: ['urgent', 'important']})).toBe(true);
    // Can strip whitespace from the list
    expect(fn({tags: ['urgent ']})).toBe(true);
  });

  it('handles whitespace in does-not-contain expression', () => {
    const expr = {
      operator: 'does-not-contain',
      field: 'tags',
      value: 'urgent ',
    };
    const fn = compileExpression(expr);
    expect(fn({tags: ['urgent', 'important']})).toBe(false);
    expect(fn({tags: ['urgent ']})).toBe(false);
  });

  it('handles whitespace in contains-regex expression', () => {
    const expr = {
      operator: 'contains-regex',
      field: 'tags',
      value: '^urgent\\s+$',
    };
    const fn = compileExpression(expr);
    // Regex explicitly expecting whitespace should be accurate - no stripping here
    expect(fn({tags: ['urgent', 'important']})).toBe(false);
    expect(fn({tags: ['urgent ']})).toBe(true);
  });

  it('handles whitespace in does-not-contain-regex expression', () => {
    const expr = {
      operator: 'does-not-contain-regex',
      field: 'tags',
      value: '^urgent\\s+$',
    };
    const fn = compileExpression(expr);
    // Regex explicitly expecting whitespace should be accurate - no stripping here
    expect(fn({tags: ['urgent', 'important']})).toBe(true);
    expect(fn({tags: ['urgent ']})).toBe(false);
  });

  it('compiles an is-one-of expression', () => {
    const expr = {
      operator: 'is-one-of',
      field: 'rockType',
      value: ['Igneous', 'Metamorphic'],
    };
    const fn = compileExpression(expr);
    expect(fn({rockType: 'Igneous'})).toBe(true);
    expect(fn({rockType: 'Metamorphic'})).toBe(true);
    expect(fn({rockType: 'Sedimentary'})).toBe(false);
    // Strict === like equal — trailing whitespace does not match
    expect(fn({rockType: 'Igneous '})).toBe(false);
    expect(fn({other: 'Igneous'})).toBe(false);
    expect(fn({rockType: 123})).toBe(false);
  });

  it('is-one-of is false when the field is missing or the target list is empty', () => {
    const missingField = compileExpression({
      operator: 'is-one-of',
      field: 'rockType',
      value: ['Igneous'],
    });
    expect(missingField({price: 100})).toBe(false);

    const emptyTargets = compileExpression({
      operator: 'is-one-of',
      field: 'rockType',
      value: [],
    });
    expect(emptyTargets({rockType: 'Igneous'})).toBe(false);

    const invalidTargets = compileExpression({
      operator: 'is-one-of',
      field: 'rockType',
      value: 'Igneous',
    });
    expect(invalidTargets({rockType: 'Igneous'})).toBe(false);
  });

  it('compiles an is-not-one-of expression', () => {
    const expr = {
      operator: 'is-not-one-of',
      field: 'rockType',
      value: ['Igneous', 'Metamorphic'],
    };
    const fn = compileExpression(expr);
    expect(fn({rockType: 'Igneous'})).toBe(false);
    expect(fn({rockType: 'Metamorphic'})).toBe(false);
    expect(fn({rockType: 'Sedimentary'})).toBe(true);
    // Strict === like not-equal — trailing whitespace is a different value
    expect(fn({rockType: 'Igneous '})).toBe(true);
    expect(fn({rockType: 123})).toBe(true);
  });

  it('is-not-one-of is true when the field is missing or the target list is empty', () => {
    const missingField = compileExpression({
      operator: 'is-not-one-of',
      field: 'rockType',
      value: ['Igneous'],
    });
    expect(missingField({price: 100})).toBe(true);

    const emptyTargets = compileExpression({
      operator: 'is-not-one-of',
      field: 'rockType',
      value: [],
    });
    expect(emptyTargets({rockType: 'Igneous'})).toBe(true);

    const invalidTargets = compileExpression({
      operator: 'is-not-one-of',
      field: 'rockType',
      value: 'Igneous',
    });
    expect(invalidTargets({rockType: 'Igneous'})).toBe(true);
  });

  it('checks that string arrays are valid', () => {
    const shouldBeArrays = [['this', 'is'], [], ['single'], ['']];
    const shouldNotBeArrays = [
      false,
      'string',
      null,
      undefined,
      1,
      ['valid', null],
      [1],
      ['valid', undefined],
      [1, ''],
    ];

    for (const should of shouldBeArrays) {
      const res = isStringArray(should);
      expect(res).toBe(true);
    }

    for (const shouldNot of shouldNotBeArrays) {
      const res = isStringArray(shouldNot);
      expect(res).toBe(false);
    }
  });

  it('exposes operator metadata flags registered with compilers', () => {
    for (const op of [
      'regex',
      'contains-regex',
      'does-not-contain-regex',
      'string-contains',
      'string-does-not-contain',
    ]) {
      expect(isFreeformConditionOperator(op)).toBe(true);
      expect(isMultiValueConditionOperator(op)).toBe(false);
      expect(isGroupConditionOperator(op)).toBe(false);
    }

    for (const op of [
      'is-one-of',
      'is-not-one-of',
      'contains-one-of',
      'does-not-contain-any-of',
      'contains-all-of',
      'does-not-contain-all-of',
    ]) {
      expect(isMultiValueConditionOperator(op)).toBe(true);
      expect(isFreeformConditionOperator(op)).toBe(false);
      expect(isGroupConditionOperator(op)).toBe(false);
    }

    for (const op of ['and', 'or']) {
      expect(isGroupConditionOperator(op)).toBe(true);
      expect(isFreeformConditionOperator(op)).toBe(false);
      expect(isMultiValueConditionOperator(op)).toBe(false);
    }

    for (const op of [
      'equal',
      'not-equal',
      'greater',
      'greater-equal',
      'less',
      'less-equal',
      'contains',
      'does-not-contain',
    ]) {
      expect(getConditionOperatorMeta(op)).toBeDefined();
      expect(isFreeformConditionOperator(op)).toBe(false);
      expect(isMultiValueConditionOperator(op)).toBe(false);
      expect(isGroupConditionOperator(op)).toBe(false);
    }

    expect(getConditionOperatorMeta('unknown-op')).toBeUndefined();
    expect(isFreeformConditionOperator(undefined)).toBe(false);
    expect(isMultiValueConditionOperator(undefined)).toBe(false);
    expect(isGroupConditionOperator(undefined)).toBe(false);
  });
});
