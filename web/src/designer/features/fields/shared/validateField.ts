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
 *   collapsed/expanded {@link FieldEditor} header `Error` chip via a per-form
 *   {@link FormValidationContext} so notebook-wide scans run at most once per
 *   edit.
 */

import {
  AGGREGATE_FIELD_NAME,
  buildFormExpressionContext,
  compileComputedExpressionWithContext,
  computedFieldOrder,
  decodeMetadataRef,
  encodeMetadataRef,
  ExpressionError,
  type ExprType,
  extractExpressionReferences,
  fieldIdsForViewset,
  type FormExpressionContext,
  getParentFormFieldIds,
  isComputedFieldName,
  isReferenceableMetadataKey,
  RELATED_RECORD_SELECTOR,
  validateExpressionVocab,
  type VocabLookupEntry,
} from '@faims3/data-model';
import {getFieldVocabFromRegistry} from '@faims3/forms';
import {createContext, useContext, useMemo} from 'react';
import {getFieldLabel, isBooleanCondition} from '@/lib/conditionUtils';
import {
  getConditionRuleValueError,
  getFieldChoiceOptions,
} from '../../../domain/conditions/conditionReferences';
import type {FieldType, NotebookUISpec} from '../../../state/initial';
import type {ConditionType} from '../../../types/condition';
import {getAggregateConfigErrors} from './aggregateConfig';

/** Form-scoped inputs shared across all fields in a section/viewset. */
export type FormValidationScope = {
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

/** Input context shared by single-field designer validation helpers. */
export type FieldValidationInput = FormValidationScope & {
  /** Immutable storage ID of the field being validated. */
  fieldName: string;
  /** Field definition from `uiSpec.fields[fieldName]`. */
  field: FieldType;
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
 * Lazily computed, per-form validation cache shared by all `FieldEditor` rows
 * and expanded `ComputedFieldEditor` panels inside a `FieldList`.
 *
 * Ensures notebook-wide parent/related scans, `computedFieldOrder` cycle
 * detection, vocabulary extraction, and per-field results are computed at most
 * once per Redux edit rather than repeated per mounted field.
 */
export type FormValidationContext = {
  /** Returns cached expression error and warnings for a computed field. */
  getComputedValidation: (fieldName: string) => ComputedExpressionValidation;
  /** Returns cached blocking field-level error messages for any field. */
  getFieldErrors: (fieldName: string) => string[];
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
 * Creates a memoized {@link FormValidationContext} for one form snapshot.
 *
 * Expensive form-wide analyses (`buildFormExpressionContext`,
 * `computedFieldOrder`, `getParentFormFieldIds`) are computed lazily on first
 * need and reused across every field in the form.
 */
export const createFormValidationContext = (
  scope: FormValidationScope
): FormValidationContext => {
  const {allFields, views, viewsets, viewsetId, customMetadata} = scope;
  const uiSpec = {fields: allFields, views, viewsets};

  let expressionContext: FormExpressionContext | undefined;
  let computedCycles: string[][] | undefined;
  let parentFormFieldIds: Set<string> | undefined;
  const vocabCache = new Map<string, VocabLookupEntry | null>();
  const computedResults = new Map<string, ComputedExpressionValidation>();
  const fieldErrorResults = new Map<string, string[]>();

  const getExpressionContext = (): FormExpressionContext => {
    if (!expressionContext) {
      expressionContext = buildFormExpressionContext({
        uiSpecification: uiSpec,
        formId: viewsetId,
      });
    }
    return expressionContext;
  };

  const getComputedCycles = (): string[][] => {
    if (!computedCycles) {
      computedCycles = computedFieldOrder({
        fields: allFields,
        fieldIds: fieldIdsForViewset({views, viewsets}, viewsetId),
      }).cycles;
    }
    return computedCycles;
  };

  const getParentFieldIds = (): Set<string> => {
    if (!parentFormFieldIds) {
      parentFormFieldIds = getParentFormFieldIds({
        uiSpecification: uiSpec,
        formId: viewsetId,
      });
    }
    return parentFormFieldIds;
  };

  const getFieldLabelFor = (id: string) =>
    (allFields[id] ? getFieldLabel(allFields[id]) : undefined) ?? id;

  const computeExpressionValidation = (
    fieldName: string,
    field: FieldType
  ): ComputedExpressionValidation => {
    const rawExpression = field['component-parameters'].expression;
    const expression = typeof rawExpression === 'string' ? rawExpression : '';
    if (expression.trim() === '') {
      return {error: null, warnings: []};
    }

    const requiredType: ExprType =
      field['component-name'] === 'ComputedText' ? 'string' : 'number';

    try {
      compileComputedExpressionWithContext({
        source: expression,
        context: getExpressionContext(),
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
      const cycle = getComputedCycles().find(path => path.includes(fieldName));
      if (cycle) {
        const loop = cycle.slice(0, -1);
        const start = loop.indexOf(fieldName);
        const chain = [
          ...loop.slice(start),
          ...loop.slice(0, start),
          fieldName,
        ];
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
        vocabCache,
        getFieldVocab: getFieldVocabFromRegistry,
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

  const getComputedValidation = (
    fieldName: string
  ): ComputedExpressionValidation => {
    const cached = computedResults.get(fieldName);
    if (cached) return cached;
    const field = allFields[fieldName];
    const result = field
      ? computeExpressionValidation(fieldName, field)
      : {error: null, warnings: []};
    computedResults.set(fieldName, result);
    return result;
  };

  const getFieldErrorsFor = (fieldName: string): string[] => {
    const cached = fieldErrorResults.get(fieldName);
    if (cached) return cached;
    const field = allFields[fieldName];
    if (!field) {
      fieldErrorResults.set(fieldName, []);
      return [];
    }

    const errors: string[] = [];
    const componentName = field['component-name'];
    const params = field['component-parameters'];

    if (isComputedFieldName(componentName)) {
      const {error} = getComputedValidation(fieldName);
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
      const rawParentFieldId = params.parentFieldId;
      const parentFieldId =
        typeof rawParentFieldId === 'string' ? rawParentFieldId : '';
      if (parentFieldId !== '' && !getParentFieldIds().has(parentFieldId)) {
        errors.push(
          'The selected parent field no longer exists on a parent form.'
        );
      }
    }

    if (componentName === AGGREGATE_FIELD_NAME) {
      errors.push(
        ...getAggregateConfigErrors({
          field,
          allFields,
          views,
          viewsets,
          viewsetId,
        })
      );
    }

    if (componentName === RELATED_RECORD_SELECTOR.name) {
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

    const unique = [...new Set(errors)];
    fieldErrorResults.set(fieldName, unique);
    return unique;
  };

  return {
    getComputedValidation,
    getFieldErrors: getFieldErrorsFor,
  };
};

/**
 * React context provided by `FieldList` so all `FieldEditor` rows and expanded
 * `ComputedFieldEditor` panels share one {@link FormValidationContext} per edit.
 */
export const FormValidationReactContext =
  createContext<FormValidationContext | null>(null);

/**
 * Consumes the shared {@link FormValidationContext} from `FieldList`, falling
 * back to a local memoized context when a field editor is rendered standalone
 * (for example in isolated unit tests).
 */
export const useFormValidationContext = (
  scope: FormValidationScope
): FormValidationContext => {
  const shared = useContext(FormValidationReactContext);
  const {allFields, views, viewsets, viewsetId, customMetadata} = scope;
  const fallback = useMemo(
    () =>
      shared
        ? null
        : createFormValidationContext({
            allFields,
            views,
            viewsets,
            viewsetId,
            customMetadata,
          }),
    [shared, allFields, views, viewsets, viewsetId, customMetadata]
  );
  return shared ?? fallback!;
};

/**
 * Standalone helper to validate a `ComputedNumber` or `ComputedText` field's
 * expression. Prefer {@link createFormValidationContext} when validating
 * multiple fields on the same form.
 */
export const validateComputedFieldExpression = (
  input: FieldValidationInput
): ComputedExpressionValidation => {
  const allFields =
    input.allFields[input.fieldName] === input.field
      ? input.allFields
      : {...input.allFields, [input.fieldName]: input.field};
  return createFormValidationContext({
    ...input,
    allFields,
  }).getComputedValidation(input.fieldName);
};

/**
 * Standalone helper to collect all known blocking field-level error messages
 * for a designer field. Prefer {@link createFormValidationContext} when
 * validating multiple fields on the same form.
 */
export const getFieldErrors = (input: FieldValidationInput): string[] => {
  const allFields =
    input.allFields[input.fieldName] === input.field
      ? input.allFields
      : {...input.allFields, [input.fieldName]: input.field};
  return createFormValidationContext({...input, allFields}).getFieldErrors(
    input.fieldName
  );
};
