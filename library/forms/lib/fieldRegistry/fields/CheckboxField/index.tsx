// SPDX-License-Identifier: Apache-2.0

/*
 * Checkbox Component
 * This component renders a checkbox field using Material-UI.
 * It integrates with the form system for managing state and includes:
 * - A heading (field heading) rendered using FieldWrapper.
 * - A subheading (help text) rendered using FieldWrapper.
 * - Error display for validation feedback.
 * Props:
 * - label (string, optional): The text displayed as the field heading.
 * - helperText (string, optional): The field help text displayed below the heading.
 * - required: To visually show if the field is required.
 * - disabled: Whether the field is disabled.
 */

import {FormControlLabel, FormHelperText} from '@mui/material';
import MuiCheckbox from '@mui/material/Checkbox';
import FormControl from '@mui/material/FormControl';
import {z} from 'zod';
import {BaseFieldParametersSchema} from '@faims3/data-model';
import {FullFieldProps} from '../../../formModule/types';
import {DefaultRenderer} from '../../../rendering/fields/fallback';
import {schemaWithAbsent} from '../../../validationModule/readableErrors';
import {FieldInfo} from '../../types';
import FieldWrapper from '../wrappers/FieldWrapper';

// ============================================================================
// Types & Schema
// ============================================================================

const CheckboxFieldPropsSchema = BaseFieldParametersSchema.extend({});

type CheckboxFieldProps = z.infer<typeof CheckboxFieldPropsSchema>;
type FieldProps = CheckboxFieldProps & FullFieldProps;

// ============================================================================
// Main Component
// ============================================================================

/**
 * Checkbox Component - A reusable checkbox field with form integration.
 */
export const Checkbox = (props: FieldProps) => {
  const {
    label,
    helperText,
    required,
    advancedHelperText,
    disabled,
    state,
    setFieldData,
    handleBlur,
  } = props;

  const checked = (state.value?.data as boolean) ?? false;
  // TODO errors
  const error = undefined;

  const handleChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    setFieldData(event.target.checked);
  };

  return (
    <FieldWrapper
      heading={label}
      subheading={helperText}
      required={required}
      advancedHelperText={advancedHelperText}
      errors={props.state.meta.errors as unknown as string[]}
    >
      <FormControl error={!!error}>
        <FormControlLabel
          control={
            <MuiCheckbox
              checked={checked}
              onChange={handleChange}
              onBlur={handleBlur}
              disabled={disabled}
            />
          }
          label="" // label shown via FieldWrapper
        />
        {error && <FormHelperText>{error}</FormHelperText>}
      </FormControl>
    </FieldWrapper>
  );
};

// ============================================================================
// Value Schema
// ============================================================================

/**
 * Generate a zod schema for the value.
 * The value is a boolean representing the checked state.
 */
const valueSchema = (props: CheckboxFieldProps) => {
  let schema = z.boolean({error: 'Please choose yes or no'});
  if (props.required) {
    schema = schema.refine(value => value === true, {
      message: 'This field is required',
    });
  }
  return schemaWithAbsent(false, schema);
};

// ============================================================================
// Field Registration
// ============================================================================

/**
 * Export a constant with the information required to register this field type
 */
export const checkboxFieldSpec: FieldInfo<FieldProps> = {
  namespace: 'faims-custom',
  name: 'Checkbox',
  returns: 'faims-core::Bool',
  component: Checkbox,
  fieldPropsSchema: CheckboxFieldPropsSchema,
  fieldDataSchemaFunction: valueSchema,
  // TODO improve this
  view: {component: DefaultRenderer, config: {}},
  conditionValueKind: 'boolean',
};
