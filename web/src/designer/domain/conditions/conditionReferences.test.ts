// SPDX-License-Identifier: Apache-2.0
/**
 * @file Unit tests for condition traversal, option/field reference rewrites,
 * and condition rule value validation.
 */

import {describe, expect, it} from 'vitest';
import {
  findOptionReferences,
  getChoiceOptionValueSet,
  getConditionRuleValueError,
  getFieldConditionKind,
  isChoiceConditionField,
  isConditionRuleValueValid,
  isFieldUsedInCondition,
  isMultiValueOperator,
  replaceFieldInCondition,
  updateConditionReferences,
} from './conditionReferences';
import type {FieldType} from '../../state/initial';
import type {ConditionType, RuleCondition} from '../../types/condition';
import {
  findInvalidConditionReferences,
  isBooleanCondition,
} from '@/lib/conditionUtils';

describe('conditionReferences — field usage and rename', () => {
  it('detects field usage in nested boolean conditions', () => {
    const condition: ConditionType = {
      operator: 'and',
      conditions: [
        {operator: 'equal', field: 'field-a', value: 'x'},
        {
          operator: 'or',
          conditions: [
            {operator: 'equal', field: 'field-b', value: 'y'},
            {operator: 'equal', field: 'field-c', value: 'z'},
          ],
        },
      ],
    };

    expect(isFieldUsedInCondition(condition, 'field-b')).toBe(true);
    expect(isFieldUsedInCondition(condition, 'field-missing')).toBe(false);
  });

  it('replaces field references recursively', () => {
    const condition: ConditionType = {
      operator: 'or',
      conditions: [
        {operator: 'equal', field: 'legacy-field', value: '1'},
        {
          operator: 'and',
          conditions: [
            {operator: 'greater', field: 'other', value: 2},
            {operator: 'equal', field: 'legacy-field', value: '3'},
          ],
        },
      ],
    };

    const updated = replaceFieldInCondition(
      condition,
      'legacy-field',
      'new-field'
    ) as ConditionType;

    expect(isFieldUsedInCondition(updated, 'legacy-field')).toBe(false);
    expect(isFieldUsedInCondition(updated, 'new-field')).toBe(true);
  });
});

const selectField: FieldType = {
  exportName: 'choice',
  'component-namespace': 'faims-custom',
  'component-name': 'Select',
  'type-returned': 'faims-core::String',
  'component-parameters': {
    name: 'choice',
    label: 'Choice',
    ElementProps: {
      options: [
        {label: 'A', value: 'A'},
        {label: 'B', value: 'B'},
      ],
    },
  },
};

const dependentField: FieldType = {
  exportName: 'dependent',
  'component-namespace': 'faims-custom',
  'component-name': 'FAIMSTextField',
  'type-returned': 'faims-core::String',
  'component-parameters': {name: 'dependent', label: 'Dependent'},
  condition: {operator: 'equal', field: 'choice', value: 'A'},
};

describe('conditionReferences — option value references', () => {
  it('finds option references in field and section conditions', () => {
    const fields: Record<string, FieldType> = {
      choice: selectField,
      dependent: dependentField,
    };

    const sectionCondition: ConditionType = {
      operator: 'equal',
      field: 'choice',
      value: 'A',
    };

    const references = findOptionReferences(
      fields,
      {sectionA: {label: 'Section A', condition: sectionCondition}},
      'choice',
      'A'
    );

    expect(references).toContain('Field: Dependent');
    expect(references).toContain('Section: Section A');
  });

  it('updates matching condition values only', () => {
    const condition: ConditionType = {
      operator: 'and',
      conditions: [
        {operator: 'equal', field: 'choice', value: 'A'},
        {operator: 'equal', field: 'other', value: 'A'},
      ],
    };

    const updated = updateConditionReferences(condition, 'choice', 'A', 'AA');

    expect(isBooleanCondition(updated)).toBe(true);
    if (!isBooleanCondition(updated)) {
      throw new Error(
        'Expected the root condition to be a boolean condition with an operator of "and" or "or"'
      );
    }

    expect(
      Array.isArray(updated.conditions) && updated.conditions.length === 2
    ).toBe(true);
    if (!Array.isArray(updated.conditions) || updated.conditions.length !== 2) {
      throw new Error(
        'Expected the updated condition to contain exactly two child conditions'
      );
    }

    const [firstCondition, secondCondition] = updated.conditions ?? [];

    expect(isBooleanCondition(firstCondition)).toBe(false);
    expect(isBooleanCondition(secondCondition)).toBe(false);
    if (
      isBooleanCondition(firstCondition) ||
      isBooleanCondition(secondCondition)
    ) {
      throw new Error(
        'Expected child conditions to be rule conditions, not boolean conditions'
      );
    }

    expect((firstCondition as RuleCondition).value).toBe('AA');
    expect((secondCondition as RuleCondition).value).toBe('A');
  });

  it('finds option-level conditions that compare against the renamed value', () => {
    const vegetation: FieldType = {
      exportName: 'vegetation',
      'component-namespace': 'faims-custom',
      'component-name': 'RadioGroup',
      'type-returned': 'faims-core::String',
      'component-parameters': {
        name: 'vegetation',
        label: 'Vegetation',
        ElementProps: {
          options: [
            {label: 'Forest', value: 'Forest'},
            {
              label: 'Wet sclerophyll',
              value: 'Wet sclerophyll',
              condition: {operator: 'equal', field: 'choice', value: 'A'},
            },
          ],
        },
      },
    };

    const references = findOptionReferences(
      {choice: selectField, dependent: dependentField, vegetation},
      {
        sectionA: {
          label: 'Section A',
          condition: {operator: 'equal', field: 'choice', value: 'A'},
        },
      },
      'choice',
      'A'
    );

    expect(references).toContain('Field: Dependent');
    expect(references).toContain('Section: Section A');
    expect(references).toContain('Option: Wet sclerophyll (Field: Vegetation)');
  });

  it('flags option-level conditions that expect a removed option value', () => {
    const choiceWithOneOption: FieldType = {
      ...selectField,
      'component-parameters': {
        ...selectField['component-parameters'],
        ElementProps: {
          options: [{label: 'B', value: 'B'}],
        },
      },
    };
    const vegetation: FieldType = {
      exportName: 'vegetation',
      'component-namespace': 'faims-custom',
      'component-name': 'RadioGroup',
      'type-returned': 'faims-core::String',
      'component-parameters': {
        name: 'vegetation',
        label: 'Vegetation',
        ElementProps: {
          options: [
            {
              label: 'Wet sclerophyll',
              value: 'Wet sclerophyll',
              condition: {operator: 'equal', field: 'choice', value: 'A'},
            },
          ],
        },
      },
    };

    const invalid = findInvalidConditionReferences(
      'choice',
      choiceWithOneOption,
      {choice: choiceWithOneOption, vegetation},
      {}
    );

    expect(invalid).toContain(
      "Option: Wet sclerophyll (Field: Vegetation) (expects 'A')"
    );
  });
});

describe('conditionReferences — rule value validation helpers', () => {
  const radioField: FieldType = {
    exportName: 'status',
    'component-namespace': 'faims-custom',
    'component-name': 'RadioGroup',
    'type-returned': 'faims-core::String',
    'component-parameters': {
      name: 'status',
      label: 'Status',
      ElementProps: {
        options: [
          {label: 'Open', value: 'Open'},
          {label: 'Closed', value: 'Closed'},
        ],
        enableOtherOption: false,
      },
    },
  };

  const multiSelectField: FieldType = {
    exportName: 'tags',
    'component-namespace': 'faims-custom',
    'component-name': 'MultiSelect',
    'type-returned': 'faims-core::Array',
    'component-parameters': {
      name: 'tags',
      label: 'Tags',
      ElementProps: {
        options: [
          {label: 'Red', value: 'Red'},
          {label: 'Blue', value: 'Blue'},
        ],
        enableOtherOption: false,
      },
    },
  };

  const otherEnabledField: FieldType = {
    ...radioField,
    'component-parameters': {
      ...radioField['component-parameters'],
      ElementProps: {
        options: [{label: 'Open', value: 'Open'}],
        enableOtherOption: true,
      },
    },
  };

  const checkboxField: FieldType = {
    exportName: 'flag',
    'component-namespace': 'faims-custom',
    'component-name': 'Checkbox',
    'type-returned': 'faims-core::Boolean',
    'component-parameters': {name: 'flag', label: 'Flag'},
  };

  it('identifies multi-value condition operators from the base registry', () => {
    expect(isMultiValueOperator('is-one-of')).toBe(true);
    expect(isMultiValueOperator('is-not-one-of')).toBe(true);
    expect(isMultiValueOperator('contains-one-of')).toBe(true);
    expect(isMultiValueOperator('does-not-contain-any-of')).toBe(true);
    expect(isMultiValueOperator('contains-all-of')).toBe(true);
    expect(isMultiValueOperator('does-not-contain-all-of')).toBe(true);
    expect(isMultiValueOperator('equal')).toBe(false);
    expect(isMultiValueOperator('contains')).toBe(false);
    expect(isMultiValueOperator('contains-regex')).toBe(false);
  });

  it('caches choice option value sets per FieldType instance', () => {
    const first = getChoiceOptionValueSet(radioField);
    const second = getChoiceOptionValueSet(radioField);
    expect(first).toBe(second);
    expect([...first]).toEqual(['Open', 'Closed']);
  });

  it('validates Checkbox, Select/RadioGroup (scalar and multi-value), MultiSelect, enableOtherOption, freeform operators, non-choice, and nullish fields', () => {
    expect(isConditionRuleValueValid(null, 'anything', 'equal')).toBe(true);
    expect(isConditionRuleValueValid(undefined, 'anything', 'equal')).toBe(
      true
    );
    expect(
      isConditionRuleValueValid(dependentField, 'free text', 'equal')
    ).toBe(true);

    // Checkbox
    expect(isConditionRuleValueValid(checkboxField, true, 'equal')).toBe(true);
    expect(isConditionRuleValueValid(checkboxField, false, 'equal')).toBe(true);
    expect(
      getConditionRuleValueError(checkboxField, 'true', 'equal')
    ).toContain('invalid boolean value');

    // RadioGroup scalar & multi-value
    expect(isConditionRuleValueValid(radioField, 'Open', 'equal')).toBe(true);
    expect(getConditionRuleValueError(radioField, 'Gone', 'equal')).toContain(
      "invalid option 'Gone'"
    );
    expect(
      isConditionRuleValueValid(radioField, ['Open', 'Closed'], 'is-one-of')
    ).toBe(true);
    expect(
      getConditionRuleValueError(radioField, 'Open', 'is-one-of')
    ).toContain('expects a list');
    expect(
      getConditionRuleValueError(radioField, ['Open', 'Gone'], 'is-not-one-of')
    ).toContain("'Gone'");

    // MultiSelect: multi-value operators, scalar `contains`, and omitted operator
    expect(
      isConditionRuleValueValid(multiSelectField, ['Red'], 'contains-one-of')
    ).toBe(true);
    expect(
      getConditionRuleValueError(multiSelectField, 'Red', 'contains-one-of')
    ).toContain('expects a list');
    expect(
      getConditionRuleValueError(
        multiSelectField,
        ['Red', 'Green'],
        'contains-all-of'
      )
    ).toContain("'Green'");
    expect(isConditionRuleValueValid(multiSelectField, 'Red', 'contains')).toBe(
      true
    );
    expect(
      getConditionRuleValueError(multiSelectField, 'Green', 'contains')
    ).toContain("invalid option 'Green'");
    expect(isConditionRuleValueValid(multiSelectField, ['Red'])).toBe(true);
    expect(getConditionRuleValueError(multiSelectField, 'Red')).toContain(
      'expects a list'
    );

    // Registry-driven field kind helpers
    expect(getFieldConditionKind(radioField)).toBe('choice');
    expect(getFieldConditionKind(multiSelectField)).toBe('multi-choice');
    expect(getFieldConditionKind(checkboxField)).toBe('boolean');
    expect(getFieldConditionKind(dependentField)).toBe('text');
    expect(
      getFieldConditionKind({
        ...dependentField,
        'component-name': 'DateTimeNow',
      })
    ).toBe('ordered');
    expect(getFieldConditionKind(null)).toBe('text');
    expect(isChoiceConditionField(radioField)).toBe(true);
    expect(isChoiceConditionField(multiSelectField)).toBe(true);
    expect(isChoiceConditionField(checkboxField)).toBe(false);
    expect(isChoiceConditionField(dependentField)).toBe(false);

    // Freeform operators bypass strict option matching
    expect(isConditionRuleValueValid(radioField, '^Op.*', 'regex')).toBe(true);
    expect(
      isConditionRuleValueValid(multiSelectField, '^Re.*', 'contains-regex')
    ).toBe(true);
    expect(isConditionRuleValueValid(radioField, 'pe', 'string-contains')).toBe(
      true
    );

    // enableOtherOption allows arbitrary custom values
    expect(
      isConditionRuleValueValid(otherEnabledField, 'Custom', 'equal')
    ).toBe(true);
  });
});
