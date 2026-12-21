// SPDX-License-Identifier: Apache-2.0

/**
 * @file Authoring-time semantic field validation for the notebook designer.
 *
 * Role in the FAIMS3 validation architecture:
 * - **Zod notebook schemas** (`@faims3/data-model` `FieldDefinitionV1_0_1Schema`,
 *   `NotebookDefinitionV1_0_1Schema`, `ConditionalExpressionSchema`, etc.) validate
 *   structural JSON shape and schema-version compatibility on import/load/save.
 *   They intentionally keep `component-parameters` `.loose()` and do not inspect
 *   cross-field references or notebook metadata keys.
 * - **Per-field Zod props schemas** (`@faims3/forms` `fieldPropsSchema`) validate
 *   an individual field's component parameters when rendering a form.
 * - **Runtime compilation** (`compileComputedExpressionForForm`,
 *   `compileUiSpecConditionals` in `@faims3/data-model`) compiles expressions and
 *   conditions into callable evaluators at notebook load, type-checking syntax
 *   and field types without blocking on designer-only metadata or fixed-vocab
 *   string comparisons.
 * - **This module** sits at the designer authoring layer above those schemas. It
 *   evaluates cross-field and cross-form semantics against the live Redux
 *   `uiSpec` and notebook custom metadata (computed expressions + cycles +
 *   metadata keys + fixed-vocab comparisons, visibility conditions, parent-field
 *   references, related-record target forms, and attachment item-count bounds).
 *   Errors reported here are non-blocking for draft persistence, and are shared
 *   by both inline field editors (e.g. {@link ComputedFieldEditor}) and the
 *   collapsed/expanded {@link FieldEditor} header `Error` chip.
 */

import {
  compileComputedExpressionForForm,
  computedFieldOrder,
  decodeMetadataRef,
  encodeMetadataRef,
  ExpressionError,
  type ExprType,
  extractExpressionReferences,
  fieldIdsForViewset,
  getParentFormFieldIds,
  isComputedFieldName,
  isReferenceableMetadataKey,
  type UiSpecModel,
  validateExpressionVocab,
} from '@faims3/data-model';
import {getFieldLabel, isBooleanCondition} from '@/lib/conditionUtils';
import {
  getConditionRuleValueError,
  getFieldChoiceOptions,
} from '../../../domain/conditions/conditionReferences';
import type {FieldType, NotebookUISpec} from '../../../state/initial';
import type {ConditionType} from '../../../types/condition';

/** Input context shared by designer field-level validation helpers. */
export type FieldValidationInput = {
  /** Immutable storage ID of the field being validated. */
  fieldName: string;
  /** Field definition from `uiSpec.fields[fieldName]`. */
  field: FieldType;
  /** Full field map for resolving cross-field references. */
  allFields: Record<string, FieldType>;
  /** All section (`views`) definitions in the notebook. */
  views: NotebookUISpec['views'];
  /** All form (`viewsets`) definitions in the notebook. */
  viewsets: NotebookUISpec['viewsets'];
  /** Owning form (`viewset`) ID, used for parent/related/cycle scoping. */
  viewsetId: string;
  /** Notebook custom metadata (`metadata.custom`) for `{_METADATA.*}` checks. */
  customMetadata: Record<string, unknown>;
};

/**
 * Validation result for a computed field's expression.
 *
 * `error` blocks a clean expression and surfaces the header `Error` chip;
 * `warnings` are advisory authoring hints (e.g. bare custom values on a field
 * with `"Other"` enabled) and do not trigger the `Error` chip.
 */
export type ComputedExpressionValidation = {
  error: string | null;
  warnings: string[];
};

/**
 * Validates a `ComputedNumber` or `ComputedText` field's expression.
 *
 * Layers four checks in order (stopping at the first blocking error):
 * 1. Expression syntax, references, and static typing via
 *    `compileComputedExpressionForForm` (`@faims3/data-model`).
 * 2. Existence and identifier safety of `{_METADATA.*}` keys against the
 *    notebook's custom metadata (which the runtime compiler does not see).
 * 3. Circular dependency detection across computed fields in the same form.
 * 4. Fixed-vocabulary option comparisons via `validateExpressionVocab`,
 *    splitting blocking `'error'` issues from advisory `'warning'` issues.
 *
 * Empty expressions return no errors and no warnings.
 */
export const validateComputedFieldExpression = ({
  fieldName,
  field,
  allFields,
  views,
  viewsets,
  viewsetId,
  customMetadata,
}: FieldValidationInput): ComputedExpressionValidation => {
  const expression =
    (field['component-parameters'].expression as string | undefined) || '';
  if (expression.trim() === '') {
    return {error: null, warnings: []};
  }

  const requiredType: ExprType =
    field['component-name'] === 'ComputedText' ? 'string' : 'number';
  const uiSpecForCompile = {
    fields: allFields,
    views,
    viewsets,
  } as unknown as UiSpecModel;
  const getFieldLabelFor = (id: string) =>
    (allFields[id] ? getFieldLabel(allFields[id]) : undefined) ?? id;

  try {
    compileComputedExpressionForForm({
      source: expression,
      uiSpecification: uiSpecForCompile,
      formId: viewsetId,
      requiredType,
    });

    // The compile pass types any key; only the designer knows which exist.
    const metadataKeys = extractExpressionReferences(expression)
      .map(decodeMetadataRef)
      .filter((key): key is string => key !== null);
    const missing = metadataKeys.find(key => !(key in customMetadata));
    if (missing) {
      return {
        error: `{${encodeMetadataRef(missing)}}: "${missing}" is not a custom metadata key on this notebook (see the Info panel)`,
        warnings: [],
      };
    }
    const unsafe = metadataKeys.find(key => !isReferenceableMetadataKey(key));
    if (unsafe) {
      return {
        error: `{${encodeMetadataRef(unsafe)}}: "${unsafe}" cannot be referenced - rename it to use only letters, numbers, hyphens and underscores`,
        warnings: [],
      };
    }

    // A cycle through this field has no evaluation order.
    const cycle = computedFieldOrder({
      fields: uiSpecForCompile.fields,
      fieldIds: fieldIdsForViewset({views, viewsets}, viewsetId),
    }).cycles.find(path => path.includes(fieldName));
    if (cycle) {
      const loop = cycle.slice(0, -1);
      const start = loop.indexOf(fieldName);
      const chain = [...loop.slice(start), ...loop.slice(0, start), fieldName];
      return {
        error: `Circular reference: ${chain.map(getFieldLabelFor).join(' -> ')}. These fields depend on each other, so none of them can be calculated.`,
        warnings: [],
      };
    }

    // Check fixed-vocabulary comparisons against field options (and defaults).
    const vocabIssues = validateExpressionVocab({
      source: expression,
      fields: allFields,
      getFieldLabel: getFieldLabelFor,
    });
    const vocabError = vocabIssues.find(issue => issue.severity === 'error');
    if (vocabError) {
      return {error: vocabError.message, warnings: []};
    }
    return {
      error: null,
      warnings: vocabIssues
        .filter(issue => issue.severity === 'warning')
        .map(issue => issue.message),
    };
  } catch (e) {
    return {
      error: e instanceof ExpressionError ? e.message : 'Invalid expression',
      warnings: [],
    };
  }
};

/**
 * Validates a saved visibility condition tree against the notebook's current
 * fields, delegating leaf value checks to {@link getConditionRuleValueError}
 * so the header `Error` chip stays in sync with `ConditionRuleInputs`.
 */
export const validateCondition = (
  condition: ConditionType,
  allFields: Record<string, FieldType>
): string[] => {
  const errors: string[] = [];

  const visit = (node: ConditionType): void => {
    if (isBooleanCondition(node)) {
      node.conditions?.forEach(visit);
      return;
    }

    const targetField = allFields[node.field];
    if (!targetField) {
      errors.push(`Condition references missing field "${node.field}".`);
      return;
    }

    const valueError = getConditionRuleValueError(
      targetField,
      node.value,
      node.operator
    );
    if (valueError) {
      errors.push(valueError);
    }
  };

  visit(condition);
  return errors;
};

/**
 * Collects all known blocking field-level error messages for a designer field.
 *
 * Used by {@link FieldEditor} to display the header `Error` chip (and its
 * tooltip) even while the field accordion is collapsed. Advisory warnings
 * (such as custom `"Other"` option hints) are intentionally excluded.
 */
export const getFieldErrors = (input: FieldValidationInput): string[] => {
  const {field, allFields, views, viewsets, viewsetId} = input;
  const errors: string[] = [];
  const componentName = field['component-name'];
  const params = field['component-parameters'];

  if (isComputedFieldName(componentName)) {
    const {error} = validateComputedFieldExpression(input);
    if (error) errors.push(error);
  }

  if (field.condition) {
    errors.push(...validateCondition(field.condition, allFields));
  }

  for (const option of getFieldChoiceOptions(field)) {
    if (option.condition) {
      errors.push(...validateCondition(option.condition, allFields));
    }
  }

  if (componentName === 'ParentFieldDisplay') {
    const parentFieldId = (params.parentFieldId as string | undefined) || '';
    if (parentFieldId !== '') {
      const candidateFieldIds = getParentFormFieldIds({
        uiSpecification: {fields: allFields, views, viewsets},
        formId: viewsetId,
      });
      if (!candidateFieldIds.has(parentFieldId)) {
        errors.push(
          'The selected parent field no longer exists on a parent form.'
        );
      }
    }
  }

  if (componentName === 'RelatedRecordSelector') {
    const relatedType = params.related_type;
    if (
      typeof relatedType === 'string' &&
      relatedType !== '' &&
      !(relatedType in viewsets)
    ) {
      errors.push(
        'The target form for this related record field no longer exists.'
      );
    }
  }

  const minItems = params.minItems;
  const maxItems = params.maxItems;
  if (
    typeof minItems === 'number' &&
    typeof maxItems === 'number' &&
    minItems > maxItems
  ) {
    errors.push('Minimum items cannot exceed maximum items.');
  }

  return [...new Set(errors)];
};
