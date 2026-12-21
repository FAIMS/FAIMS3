// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: computedFields.ts
 * Description:
 *   Computed field evaluation. Lives in @faims3/data-model so the app and
 *   server-side evaluation share one implementation; the forms library binds
 *   it to the tanstack form.
 */

import {
  CompiledUiSpecModel,
  ExprValue,
  fieldIdsForViewset,
  decodeParentRef,
  isParentRef,
  isRelatedRef,
  splitRelatedReference,
  ValuesObject,
} from '../uiSpecification';
import {logWarn} from '../logging';
import {
  FieldValueMapperLookup,
  getBuiltinFieldValueMapper,
  getFieldExprType,
  mapFieldValueForEvaluation,
} from './fieldValueMappers';
import {RecordContext} from './recordContext';
import {TEMPLATED_STRING_FIELD_NAME} from './templatedFields';
import {coerceToExprType, hasComputedValueChanged} from './valueUtils';
import {
  decodeMetadataRef,
  isMetadataRef,
  METADATA_EXPR_TYPE,
} from '../uiSpecification';

/** Computed field component names (ComputedNumber / ComputedText). */
const COMPUTED_FIELD_NAMES = ['ComputedNumber', 'ComputedText'];

/**
 * Component names whose values are themselves derived. These are excluded as
 * local inputs to a computed expression to avoid evaluation ordering
 * problems; referencing one yields a blank (incomplete) result. Parent and
 * linked derived fields are still usable — their stored values carry no
 * ordering problem (see resolveParentRef).
 */
const DERIVED_FIELD_NAMES = [
  ...COMPUTED_FIELD_NAMES,
  TEMPLATED_STRING_FIELD_NAME,
];

/** Whether `componentName` is a computed field. */
export function isComputedFieldName(componentName: string): boolean {
  return COMPUTED_FIELD_NAMES.includes(componentName);
}

/** Whether `componentName` is a derived field (computed or templated). */
export function isDerivedFieldName(componentName: string): boolean {
  return DERIVED_FIELD_NAMES.includes(componentName);
}

/**
 * Recomputes all computed field (ComputedNumber/ComputedText) values in the
 * given form from current values. Expressions are compiled and type checked
 * once when the notebook loads (see compileUiSpecConditionals); this reads
 * the precompiled evaluator off each field and applies it against current
 * values. Recompute-all-and-diff, matching the templated-field recompute.
 *
 * <Rel-Field-ID>.<Field-ID> references resolve from the record linked through
 * a single-link Related Records field (context.relatedValues), and
 *
 * _PARENT.<Field-ID> references resolve from the parent record's stored values
 * supplied via context.parentValues (see resolveParentValues). A referenced
 * parent value that is missing - including when the record has no parent -
 * leaves the result blank.
 *
 * _METADATA.<key> references resolve from the notebook's custom metadata
 * (context.metadataValues); an undefined key leaves the result blank.
 *
 * @param values Current form data values
 * @param uiSpecification The compiled UI spec (see compileUiSpecConditionals)
 * @param formId The target form ID to update
 * @param context Record context, carrying parent values if resolved
 * @returns Whether anything changed, and the new values keyed by field name
 */
export function recomputeComputedFields({
  values,
  uiSpecification,
  formId,
  context,
  getValueMapper = getBuiltinFieldValueMapper,
}: {
  values: ValuesObject;
  uiSpecification: CompiledUiSpecModel;
  formId: string;
  context?: RecordContext;
  getValueMapper?: FieldValueMapperLookup;
}): {changes: boolean; updates: Record<string, ExprValue | null>} {
  // Fields in this form: the union of its views' field lists.
  const formFieldNames = fieldIdsForViewset(uiSpecification, formId);

  // Field names in this form, the derived ones (excluded as inputs), and the
  // computed fields to evaluate (with their precompiled evaluators).
  const formFields = new Set<string>();
  const derivedFields = new Set<string>();
  const computedFields: {
    fieldName: string;
    expressionFn: (scope: Map<string, ExprValue>) => ExprValue | null;
    references: string[];
    // References the expression allows to be blank.
    optional: Set<string>;
    order?: number;
  }[] = [];

  for (const fieldName of formFieldNames) {
    formFields.add(fieldName);
    const fieldDetails = uiSpecification.fields[fieldName];
    if (!fieldDetails) {
      continue;
    }
    const componentName = fieldDetails['component-name'];

    if (isDerivedFieldName(componentName)) {
      derivedFields.add(fieldName);
    }
    if (COMPUTED_FIELD_NAMES.includes(componentName)) {
      // Expression is compiled at notebook load and attached in place; read it
      // off the compiled field definition.
      const expressionFn = fieldDetails.expressionFn;
      const references = fieldDetails.expressionRefs;
      if (!expressionFn || !references) {
        logWarn(
          `${componentName} has no compiled expression - cannot evaluate. ` +
            'Was the UI spec compiled (compileUiSpecConditionals)?'
        );
        continue;
      }
      computedFields.push({
        fieldName,
        expressionFn,
        references,
        optional: new Set(fieldDetails.expressionOptionalRefs ?? []),
        order: fieldDetails.expressionOrder,
      });
    }
  }

  // Evaluate in dependency order; fields with no position go last.
  const rank = (order?: number) => order ?? Number.MAX_SAFE_INTEGER;
  computedFields.sort((a, b) => rank(a.order) - rank(b.order));
  // Results so far this pass, read by later computed fields.
  const computedResults = new Map<string, ExprValue | null>();

  const resolveRawFieldValue = (
    raw: unknown,
    fieldId: string
  ): ExprValue | null => {
    const fieldDef = uiSpecification.fields[fieldId];
    return coerceToExprType(
      mapFieldValueForEvaluation(raw, fieldDef, getValueMapper),
      getFieldExprType(fieldDef, getValueMapper)
    );
  };

  // Resolves a local field name to a typed value, or null when missing,
  // mistyped, or derived and not yet evaluated.
  const resolveField = (name: string): ExprValue | null => {
    if (computedResults.has(name)) {
      return computedResults.get(name) ?? null;
    }
    if (derivedFields.has(name)) {
      return null;
    }
    return resolveRawFieldValue(values[name], name);
  };

  // Resolves a _PARENT.<Field-ID> reference from the parent's stored values.
  // Parent derived fields ARE usable: their stored values carry no evaluation
  // ordering problem, and persist-on-save is what guarantees they exist.
  // Field IDs are globally unique in the uiSpec, so the field's type can be
  // looked up directly.
  const resolveParentRef = (ref: string): ExprValue | null => {
    const parentFieldId = decodeParentRef(ref);
    if (parentFieldId === null) {
      return null;
    }
    return resolveRawFieldValue(
      context?.parentValues?.[parentFieldId],
      parentFieldId
    );
  };

  // Resolves a _METADATA.<key> reference from the notebook's custom metadata.
  const resolveMetadataRef = (ref: string): ExprValue | null => {
    const key = decodeMetadataRef(ref);
    if (key === null) {
      return null;
    }
    return coerceToExprType(context?.metadataValues?.[key], METADATA_EXPR_TYPE);
  };

  // Resolves a <Rel-Field-ID>.<Field-ID> reference from the linked record's
  // stored values (see resolveRelatedValues). As with parent references, the
  // linked record's derived fields are usable and the field's type is looked
  // up directly by its globally unique ID.
  const resolveRelatedRef = (ref: string): ExprValue | null => {
    const parts = splitRelatedReference(ref);
    if (!parts) return null;
    return resolveRawFieldValue(
      context?.relatedValues?.[parts.relFieldId]?.[parts.fieldId],
      parts.fieldId
    );
  };

  let changes = false;
  const updates: Record<string, ExprValue | null> = {};

  for (const {
    fieldName,
    expressionFn,
    references,
    optional,
  } of computedFields) {
    // Build the scope from referenced symbols: parent, metadata and linked
    // references resolve from the record context, local references from
    // fields in this form; any other symbol is unknown and skipped. A
    // reference with no usable value leaves the result blank, unless the
    // expression allows it to be blank, in which case it gets no entry.
    const scope = new Map<string, ExprValue>();
    let incomplete = false;
    for (const ref of references) {
      let value: ExprValue | null;
      if (isParentRef(ref)) {
        value = resolveParentRef(ref);
      } else if (isMetadataRef(ref)) {
        value = resolveMetadataRef(ref);
      } else if (formFields.has(ref)) {
        value = resolveField(ref);
      } else if (isRelatedRef(ref)) {
        value = resolveRelatedRef(ref);
      } else {
        continue;
      }
      if (value === null) {
        if (optional.has(ref)) {
          continue;
        }
        incomplete = true;
        break;
      }
      scope.set(ref, value);
    }

    let result = incomplete ? null : expressionFn(scope);
    // An empty-string result displays as blank; store it as null so repeat
    // recomputes compare equal.
    if (result === '') {
      result = null;
    }
    computedResults.set(fieldName, result);

    if (hasComputedValueChanged(values[fieldName], result)) {
      updates[fieldName] = result;
      changes = true;
    }
  }

  return {changes, updates};
}
