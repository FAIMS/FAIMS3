// SPDX-License-Identifier: Apache-2.0

/**
 * @file Pure helpers for walking and rewriting visibility conditions (field + option refs).
 */

import {getFieldLabel, isBooleanCondition} from '@/lib/conditionUtils';
import {
  isFreeformConditionOperator,
  isMultiValueConditionOperator,
} from '@faims3/data-model';
import {
  type FieldConditionValueKind,
  getFieldConditionValueKind,
} from '@faims3/forms';
import type {FieldType} from '../../state/initial';
import type {ConditionRuleOperator, ConditionType} from '../../types/condition';

/**
 * True if any leaf in the tree compares against `fieldName`.
 *
 * @param condition - Condition or group; null/undefined is false.
 * @param fieldName - Field id to look for.
 * @returns Whether the field is referenced.
 */
export const isFieldUsedInCondition = (
  condition: ConditionType | null | undefined,
  fieldName: string
): boolean => {
  if (!condition) return false;

  // Composite: true if any child references the field.
  if (isBooleanCondition(condition) && condition.conditions) {
    return condition.conditions.some(subCondition =>
      isFieldUsedInCondition(subCondition, fieldName)
    );
  }

  if ('field' in condition && condition.field === fieldName) {
    return true;
  }

  return false;
};

/**
 * Rewrites leaf `field` ids from `oldFieldName` to `newFieldName` throughout the tree.
 *
 * @param condition - Subtree to transform.
 * @param oldFieldName - Previous field id.
 * @param newFieldName - New field id after rename.
 * @returns Updated tree; same structure when nothing matched `oldFieldName`.
 */
export const replaceFieldInCondition = (
  condition: ConditionType | null | undefined,
  oldFieldName: string,
  newFieldName: string
): ConditionType | null | undefined => {
  if (!condition) return condition;

  if (isBooleanCondition(condition) && condition.conditions) {
    return {
      ...condition,
      conditions: condition.conditions.map(subCondition =>
        replaceFieldInCondition(subCondition, oldFieldName, newFieldName)
      ) as ConditionType[],
    };
  }

  if ('field' in condition && condition.field === oldFieldName) {
    return {...condition, field: newFieldName};
  }

  return condition;
};

type ViewConditionMap = Record<
  string,
  {
    label: string;
    condition?: ConditionType;
  }
>;

type ChoiceOptionWithCondition = {
  label: string;
  value: string;
  condition?: ConditionType | null;
};

/**
 * Choice options on a field, if it has an `ElementProps.options` list.
 */
export const getFieldChoiceOptions = (
  field: FieldType
): ChoiceOptionWithCondition[] => {
  const elementProps = (
    field['component-parameters'] as {
      ElementProps?: {options?: ChoiceOptionWithCondition[]};
    }
  ).ElementProps;
  return elementProps?.options ?? [];
};

/**
 * Whether a condition tree references `fieldName` with `expectedValue` (scalar or array member).
 *
 * @param condition - Leaf or AND/OR group.
 * @param fieldName - Field id to match.
 * @param expectedValue - Option value to find (e.g. old select value).
 * @returns True if any matching leaf uses that value.
 */
const doesConditionContainValue = (
  condition: ConditionType,
  fieldName: string,
  expectedValue: string
): boolean => {
  // AND/OR groups: any branch may contain the value.
  if (isBooleanCondition(condition) && condition.conditions) {
    return condition.conditions.some(subCondition =>
      doesConditionContainValue(subCondition, fieldName, expectedValue)
    );
  }

  if ('field' in condition && condition.field !== fieldName) {
    return false;
  }

  if ('value' in condition && Array.isArray(condition.value)) {
    return condition.value.includes(expectedValue);
  }

  return 'value' in condition && condition.value === expectedValue;
};

/**
 * Lists human-readable places (field or section labels) that still use `oldValue`
 * for conditions on `fieldName` (e.g. before renaming a select option).
 *
 * @param allFields - Full field map.
 * @param allFviews - Sections with optional visibility conditions.
 * @param fieldName - Field whose option is changing.
 * @param oldValue - Option value to search for.
 * @returns Messages like "Field: …" / "Section: …".
 */
export const findOptionReferences = (
  allFields: Record<string, FieldType>,
  allFviews: ViewConditionMap,
  fieldName: string,
  oldValue: string
): string[] => {
  const references: string[] = [];

  // Field-level conditions
  for (const [fieldId, fieldDefinition] of Object.entries(allFields)) {
    if (
      fieldDefinition.condition &&
      doesConditionContainValue(fieldDefinition.condition, fieldName, oldValue)
    ) {
      references.push(
        `Field: ${fieldDefinition['component-parameters'].label ?? fieldId}`
      );
    }
  }

  // Section-level conditions
  for (const [sectionId, sectionDefinition] of Object.entries(allFviews)) {
    if (
      sectionDefinition.condition &&
      doesConditionContainValue(
        sectionDefinition.condition,
        fieldName,
        oldValue
      )
    ) {
      references.push(`Section: ${allFviews[sectionId].label}`);
    }
  }

  // Option-level conditions on any choice field
  for (const [fieldId, fieldDefinition] of Object.entries(allFields)) {
    const fieldLabel = fieldDefinition['component-parameters'].label ?? fieldId;
    for (const option of getFieldChoiceOptions(fieldDefinition)) {
      if (
        option.condition &&
        doesConditionContainValue(option.condition, fieldName, oldValue)
      ) {
        references.push(`Option: ${option.label} (Field: ${fieldLabel})`);
      }
    }
  }

  return references;
};

/**
 * Immutable rewrite: replace `oldValue` with `newValue` wherever `fieldName` is compared.
 *
 * @param condition - Condition subtree to copy and update.
 * @param fieldName - Target field id.
 * @param oldValue - Previous literal (or array element).
 * @param newValue - Replacement literal.
 * @returns New condition tree.
 */
export const updateConditionReferences = (
  condition: ConditionType,
  fieldName: string,
  oldValue: string,
  newValue: string
): ConditionType => {
  // Recurse into AND/OR groups.
  if (isBooleanCondition(condition) && condition.conditions) {
    return {
      ...condition,
      conditions: condition.conditions.map(subCondition =>
        updateConditionReferences(subCondition, fieldName, oldValue, newValue)
      ),
    };
  }

  if ('field' in condition && condition.field !== fieldName) {
    return condition;
  }

  if ('value' in condition && Array.isArray(condition.value)) {
    return {
      ...condition,
      value: condition.value.map(value =>
        value === oldValue ? newValue : value
      ),
    };
  }

  if ('value' in condition && condition.value === oldValue) {
    return {
      ...condition,
      value: newValue,
    };
  }

  return condition;
};

/**
 * Resolves the registered condition value kind for a designer field from the
 * `@faims3/forms` field registry (defaulting to `'text'` for unknown or nullish
 * fields).
 */
export const getFieldConditionKind = (
  field: FieldType | null | undefined
): FieldConditionValueKind => {
  if (!field) return 'text';
  return getFieldConditionValueKind({
    namespace: field['component-namespace'] ?? 'faims-custom',
    name: field['component-name'],
  });
};

/**
 * True when the field's registered `conditionValueKind` represents a
 * predefined choice list (`'choice'` or `'multi-choice'`).
 */
export const isChoiceConditionField = (
  field: FieldType | null | undefined
): boolean => {
  const kind = getFieldConditionKind(field);
  return kind === 'choice' || kind === 'multi-choice';
};

const choiceOptionValueSetCache = new WeakMap<FieldType, Set<string>>();

/**
 * Returns a cached `Set` of option values for a choice field, keyed by the
 * immutable Redux `FieldType` reference so repeated condition validations do
 * not rebuild the set per rule leaf.
 */
export const getChoiceOptionValueSet = (field: FieldType): Set<string> => {
  let cached = choiceOptionValueSetCache.get(field);
  if (!cached) {
    cached = new Set(getFieldChoiceOptions(field).map(option => option.value));
    choiceOptionValueSetCache.set(field, cached);
  }
  return cached;
};

/**
 * True for condition operators registered with `multiValue: true` in
 * `@faims3/data-model` (whose RHS `value` is `string[]`, such as `is-one-of`,
 * `is-not-one-of`, `contains-one-of`, `contains-all-of`, etc.).
 */
export const isMultiValueOperator = (
  operator: ConditionRuleOperator
): boolean => isMultiValueConditionOperator(operator);

/**
 * Validates a single condition rule's stored `value` against the target
 * field's current definition (choice option list or Checkbox boolean), driven
 * by the `@faims3/forms` field registry and `@faims3/data-model` condition
 * operator registry.
 *
 * Shared by the condition rule editor (`ConditionRuleInputs`) for inline
 * invalid-value highlighting, `findInvalidConditionReferences` in
 * `conditionUtils.ts`, and designer field validation (`validateField`) for the
 * field header Error chip.
 *
 * @returns A human-readable error message, or `null` when the value is valid.
 */
export const getConditionRuleValueError = (
  targetField: FieldType | null | undefined,
  value: unknown,
  operator?: ConditionRuleOperator
): string | null => {
  if (!targetField) return null;

  const conditionKind = getFieldConditionKind(targetField);
  const fieldLabel =
    getFieldLabel(targetField) ||
    targetField['component-parameters'].name ||
    'field';

  if (conditionKind === 'boolean') {
    return value === true || value === false
      ? null
      : `Condition on "${fieldLabel}" has an invalid boolean value.`;
  }

  if (
    (conditionKind !== 'choice' && conditionKind !== 'multi-choice') ||
    (operator !== undefined && isFreeformConditionOperator(operator))
  ) {
    return null;
  }

  const elementProps = (
    targetField['component-parameters'] as {
      ElementProps?: {enableOtherOption?: boolean};
    }
  ).ElementProps;
  if (elementProps?.enableOtherOption === true) {
    return null;
  }

  const validValues = getChoiceOptionValueSet(targetField);
  const expectsMultiValue =
    operator !== undefined
      ? isMultiValueConditionOperator(operator)
      : conditionKind === 'multi-choice';

  if (expectsMultiValue) {
    if (!Array.isArray(value)) {
      return `Condition on "${fieldLabel}" expects a list of valid options.`;
    }
    const invalid = value.filter(
      item => typeof item !== 'string' || !validValues.has(item)
    );
    return invalid.length > 0
      ? `Condition on "${fieldLabel}" uses invalid option(s): ${invalid.map(v => `'${String(v)}'`).join(', ')}.`
      : null;
  }

  return typeof value === 'string' && validValues.has(value)
    ? null
    : `Condition on "${fieldLabel}" uses invalid option '${String(value)}'.`;
};

/**
 * Boolean convenience wrapper around {@link getConditionRuleValueError}.
 */
export const isConditionRuleValueValid = (
  targetField: FieldType | null | undefined,
  value: unknown,
  operator?: ConditionRuleOperator
): boolean => getConditionRuleValueError(targetField, value, operator) === null;
