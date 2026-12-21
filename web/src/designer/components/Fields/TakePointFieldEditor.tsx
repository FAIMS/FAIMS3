// SPDX-License-Identifier: Apache-2.0
/**
 * TakePointFieldEditor
 *
 * This editor exists because TakePoint needs a custom "Button Label Text" field
 * that isn't part of BaseFieldEditor. Without this, TakePoint would just fall
 * through to BaseFieldEditor which only provides Field Heading, Export Title, Helper Text, etc.
 */

import {Grid} from '@mui/material';
import {TakePointFieldProps} from '@faims3/forms';
import {withUpdatedField} from '../../features/fields/shared/updateField';
import {useAppDispatch, useAppSelector} from '../../state/hooks';
import {fieldUpdated} from '../../store/slices/uiSpec';
import {BaseFieldEditor} from './BaseFieldEditor';
import {ButtonLabelField} from './ButtonLabelField';

/**
 * GPS capture field: custom “button label” plus standard {@link BaseFieldEditor} props.
 */
export const TakePointFieldEditor = ({fieldName}: {fieldName: string}) => {
  const field = useAppSelector(
    state => state.notebook.uiSpec.present.fields[fieldName]
  );
  const dispatch = useAppDispatch();

  const buttonLabelText =
    (field['component-parameters'] as unknown as TakePointFieldProps)
      .buttonLabelText ?? '';

  const updateButtonLabel = (value: string) => {
    const newField = withUpdatedField(field, nextField => {
      if (value.trim()) {
        nextField['component-parameters'].buttonLabelText = value;
      } else {
        delete nextField['component-parameters'].buttonLabelText;
      }
    });
    dispatch(fieldUpdated({fieldName, newField}));
  };

  return (
    <BaseFieldEditor fieldName={fieldName}>
      <Grid container>
        <Grid size={{xs: 12, sm: 6}}>
          <ButtonLabelField
            value={buttonLabelText}
            helperText="Custom text for the button. If empty, the field heading will be used."
            placeholder="Leave empty to use the field heading"
            onChange={updateButtonLabel}
          />
        </Grid>
      </Grid>
    </BaseFieldEditor>
  );
};
