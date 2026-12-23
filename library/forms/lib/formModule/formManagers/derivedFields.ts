// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: derivedFields.ts
 * Description:
 *   Form binding for derived-field evaluation. The passes and their order
 *   live in @faims3/data-model; this module binds them to the tanstack form.
 */

import {
  CompiledUiSpecModel,
  FieldValueMapperLookup,
  RecordContext,
  runDerivedFieldPasses,
} from '@faims3/data-model';
import {getFieldInfo} from '../../fieldRegistry/registry';
import {formDataExtractor, writeFieldUpdates} from '../../utils';
import {FaimsForm} from '../types';
import {registryTemplateFunctionLookup} from './templatedFields';

/** Looks up a field's valueMapper from the forms field registry. */
export const registryValueMapperLookup: FieldValueMapperLookup = ({
  namespace,
  name,
}) => getFieldInfo({namespace, name}).fieldInfo.valueMapper;

/**
 * Form-ready onChange entrypoint for derived fields. Runs the passes and
 * writes back any changed values.
 *
 * @param form The tanstack form
 * @param formId The target form ID to update
 * @param uiSpec The compiled UI spec
 * @param context Record context, carrying parent and linked values if resolved
 * @param runListeners Whether tanstack should fire listeners for the update
 * @returns True iff a change was detected
 */
export function onChangeDerivedFields({
  form,
  uiSpec,
  formId,
  context,
  runListeners,
}: {
  form: FaimsForm;
  formId: string;
  uiSpec: CompiledUiSpecModel;
  context: RecordContext;
  runListeners: boolean;
}): boolean {
  const {changes, updates} = runDerivedFieldPasses({
    formId,
    uiSpecification: uiSpec,
    values: formDataExtractor({fullData: form.state.values}),
    context,
    getTemplateFunction: registryTemplateFunctionLookup,
    getValueMapper: registryValueMapperLookup,
  });

  writeFieldUpdates({form, updates, runListeners});

  return changes;
}
