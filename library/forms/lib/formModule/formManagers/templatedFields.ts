// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: templatedFields.ts
 * Description:
 *   Form bindings for templated string evaluation. The evaluation lives in
 *   @faims3/data-model so it can run in the app and server-side alike; this
 *   module binds it to the field registry and the tanstack form.
 */

import {
  recomputeDerivedFields as recomputeDerivedFieldsCore,
  RecordContext,
  TemplateFunctionLookup,
  UiSpecModel,
  ValuesObject,
} from '@faims3/data-model';
import {getFieldInfo} from '../../fieldRegistry/registry';

// Template functions resolve through the field registry. Registry entries
// reference functions defined in data-model's builtin map, keeping client and
// server evaluation identical.
export const registryTemplateFunctionLookup: TemplateFunctionLookup = ({
  namespace,
  name,
}) => getFieldInfo({namespace, name}).fieldInfo.templateFunction;

/**
 * Recomputes templated string values for the given form; see the core in
 * @faims3/data-model. Bound to the field registry lookup.
 */
export function recomputeDerivedFields(args: {
  values: ValuesObject;
  uiSpecification: UiSpecModel;
  formId: string;
  context: RecordContext;
}): {changes: boolean; updates: Record<string, string>} {
  return recomputeDerivedFieldsCore({
    ...args,
    getTemplateFunction: registryTemplateFunctionLookup,
  });
}
