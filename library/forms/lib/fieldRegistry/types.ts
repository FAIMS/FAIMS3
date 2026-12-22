// SPDX-License-Identifier: Apache-2.0
import {
  FieldValueMapper,
  FieldVocabExtractor,
  FormDataEntry,
} from '@faims3/data-model';
import z from 'zod';
import {FullFieldProps} from '../formModule/types';
import {DataViewFieldRegistryEntry} from '../rendering/types';

/**
 * How a field's values behave in visibility conditions:
 * - `'choice'`: single-select from `ElementProps.options` (RadioGroup, Select)
 * - `'multi-choice'`: multi-select array from `ElementProps.options` (MultiSelect)
 * - `'boolean'`: true/false toggle (Checkbox)
 * - `'ordered'`: numeric or date/time value supporting order comparisons
 *   without string-only operators (NumberField, PercentageSlider, Date* pickers)
 * - `'text'` (default when omitted): freeform text comparisons
 */
export type FieldConditionValueKind =
  | 'choice'
  | 'multi-choice'
  | 'boolean'
  | 'ordered'
  | 'text';

export type FieldReturnType =
  | 'faims-attachment::Files'
  | 'faims-core::Array'
  | 'faims-core::Bool'
  | 'faims-core::Date'
  | 'faims-core::Email'
  | 'faims-core::Integer'
  | 'faims-core::JSON'
  | 'faims-core::Number'
  | 'faims-core::Relationship'
  | 'faims-core::String'
  | 'faims-pos::Location';

// FieldInfo is the information required to register a field type
// and will be provided by each field implementation

export interface FieldInfo<T extends FullFieldProps = FullFieldProps> {
  namespace: string; // Namespace of the field
  name: string; // Field name within the namespace
  returns: FieldReturnType | null; // The type returned by this field
  component: React.ComponentType<T & Record<string, unknown>>;
  // The view entry
  view: DataViewFieldRegistryEntry;

  // validation
  fieldPropsSchema?: z.ZodTypeAny; // schema to validate the field properties
  fieldDataSchemaFunction?: (props: any) => z.ZodTypeAny; // function to generate a schema to validate the field value based on props

  // progress checking - defaults to using basic non-empty/null check
  isCompleteFunction?: (formData: FormDataEntry) => boolean;

  /**
   * When set, used when expanding Mustache templates (templated string fields)
   * to turn the field's stored value into a display string. Otherwise values
   * are passed through to Mustache as today (objects may stringify poorly).
   * Define the function in @faims3/data-model's builtin template function
   * map (derivedFields/templateFunctions.ts) and reference it here, so
   * server-side evaluation stays identical to the form's.
   */
  templateFunction?: (value: unknown) => string;
  /**
   * When set, maps the field's raw stored value (e.g. a JSON object) to a
   * scalar value (`number` | `string` | `boolean` | `null`) for conditional
   * logic and computed expressions, and declares its expression type.
   * Define the mapper in `@faims3/data-model`'s builtin value mapper map
   * (`derivedFields/fieldValueMappers.ts`) and reference it here so
   * server-side, designer, and form evaluation stay identical.
   */
  valueMapper?: FieldValueMapper;
  /**
   * When true, this field type is not offered as a source for
   * ParentFieldDisplay (e.g. relationship fields, display-only fields with
   * no meaningful single value). Defaults to false.
   */
  excludeFromParentDisplay?: boolean;
  /**
   * When true, Field.tsx subscribes this control to ConditionValuesContext
   * so option-level visibility can re-filter when sibling / parent / metadata
   * values change. TanStack `form.Field` only re-renders on this field's own
   * state. Defaults to false.
   */
  consumesConditionValues?: boolean;
  /**
   * How this field's values behave in visibility conditions (allowed operators,
   * value editor, and option validation). Defaults to `'text'`.
   */
  conditionValueKind?: FieldConditionValueKind;
  /**
   * When set, extracts the field's fixed vocabulary for expression validation
   * and option autocomplete. Define the extractor in `@faims3/data-model`
   * (`uiSpecification/expressionVocab.ts`) and reference it here so both
   * packages share one implementation.
   */
  extractVocab?: FieldVocabExtractor;
}
