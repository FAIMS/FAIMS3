// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: derivedFieldPasses.ts
 * Description:
 *   The one definition of the order the derived-field passes run in. The form
 *   and the read-time resolver both evaluate through it.
 */

import {CompiledUiSpecModel, ExprValue, ValuesObject} from '../uiSpecification';
import {recomputeComputedFields} from './computedFields';
import {
  FieldValueMapperLookup,
  getBuiltinFieldValueMapper,
} from './fieldValueMappers';
import {RecordContext} from './recordContext';
import {recomputeDerivedFields} from './templatedFields';
import {
  getBuiltinTemplateFunction,
  TemplateFunctionLookup,
} from './templateFunctions';

/**
 * Runs the derived-field passes for one form in their fixed order: computed,
 * aggregate, computed, templated.
 *
 * Computed runs first so a template embedding a computed value reads the
 * fresh result. The aggregate pass slots in after it, followed by a second
 * computed pass for expressions that read an aggregate. Templated runs last.
 * Each pass reads the values the earlier passes produced.
 *
 * @param templated False skips the templated pass, for callers that leave
 * templated strings as stored
 * @returns Whether anything changed, and the new values keyed by field name
 */
export function runDerivedFieldPasses({
  values,
  uiSpecification,
  formId,
  context,
  getTemplateFunction = getBuiltinTemplateFunction,
  getValueMapper = getBuiltinFieldValueMapper,
  templated = true,
}: {
  values: ValuesObject;
  uiSpecification: CompiledUiSpecModel;
  formId: string;
  context: RecordContext;
  getTemplateFunction?: TemplateFunctionLookup;
  getValueMapper?: FieldValueMapperLookup;
  templated?: boolean;
}): {changes: boolean; updates: Record<string, ExprValue | null>} {
  let current = values;
  let changes = false;
  const updates: Record<string, ExprValue | null> = {};
  const apply = (pass: {
    changes: boolean;
    updates: Record<string, ExprValue | null>;
  }) => {
    Object.assign(updates, pass.updates);
    current = {...current, ...pass.updates};
    changes ||= pass.changes;
  };

  apply(
    recomputeComputedFields({
      values: current,
      uiSpecification,
      formId,
      context,
      getValueMapper,
    })
  );
  if (templated) {
    apply(
      recomputeDerivedFields({
        values: current,
        uiSpecification,
        formId,
        context,
        getTemplateFunction,
      })
    );
  }
  return {changes, updates};
}
