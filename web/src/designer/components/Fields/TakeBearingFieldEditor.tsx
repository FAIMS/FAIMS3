// SPDX-License-Identifier: Apache-2.0

import {useTextFieldLengthLimit} from '@/hooks/use-input-char-limit';
import {TakeBearingFieldProps} from '@faims3/forms';
import {FormControl, Grid, MenuItem, Select} from '@mui/material';
import {withUpdatedField} from '../../features/fields/shared/updateField';
import {useAppDispatch, useAppSelector} from '../../state/hooks';
import {fieldUpdated} from '../../store/slices/uiSpec';
import DebouncedTextField from '../debounced-text-field';
import {BaseFieldEditor} from './BaseFieldEditor';
import {SimpleFieldWrapper} from './SimpleFieldWrapper';

const MAX_NUM_CHARACTERS_BUTTON_LENGTH = 40;

const PRECISION_OPTIONS = [
  {value: 0, label: '0 — Whole degrees (e.g. 142°)'},
  {value: 1, label: '1 — Tenths of a degree (e.g. 142.5°)'},
  {value: 2, label: '2 — Hundredths of a degree (e.g. 142.53°)'},
] as const;

/**
 * Compass bearing capture field editor: precision (decimal places) dropdown
 * and optional custom button label, plus standard {@link BaseFieldEditor} props.
 */
export const TakeBearingFieldEditor = ({fieldName}: {fieldName: string}) => {
  const field = useAppSelector(
    state => state.notebook.uiSpec.present.fields[fieldName]
  );
  const dispatch = useAppDispatch();

  const params = field[
    'component-parameters'
  ] as unknown as TakeBearingFieldProps;
  const precision =
    typeof params.precision === 'number' && Number.isInteger(params.precision)
      ? params.precision
      : 0;
  const buttonLabelText = params.buttonLabelText ?? '';

  const updatePrecision = (nextPrecision: number) => {
    const newField = withUpdatedField(field, nextField => {
      nextField['component-parameters'].precision = nextPrecision;
    });
    dispatch(fieldUpdated({fieldName, newField}));
  };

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

  const {
    errorText: buttonLabelErrorTxt,
    inputValue: buttonLabelValue,
    validateAndUpdate: validateAndUpdateButtonLabelText,
  } = useTextFieldLengthLimit({
    maxLength: MAX_NUM_CHARACTERS_BUTTON_LENGTH,
    initialValue: buttonLabelText,
  });

  return (
    <BaseFieldEditor fieldName={fieldName}>
      <Grid container spacing={2}>
        <Grid size={{xs: 12, sm: 6}}>
          <SimpleFieldWrapper
            heading="Precision (decimal places)"
            helperText="Number of decimal places stored and displayed for captured bearings."
          >
            <FormControl fullWidth size="small">
              <Select
                value={precision}
                onChange={event => updatePrecision(Number(event.target.value))}
                inputProps={{'aria-label': 'Precision (decimal places)'}}
              >
                {PRECISION_OPTIONS.map(option => (
                  <MenuItem key={option.value} value={option.value}>
                    {option.label}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
          </SimpleFieldWrapper>
        </Grid>

        <Grid size={{xs: 12, sm: 6}}>
          <SimpleFieldWrapper
            heading="Button Label Text"
            helperText="Custom text for the capture button. Defaults to 'Take bearing' if empty."
          >
            <DebouncedTextField
              variant="outlined"
              label=""
              value={buttonLabelValue}
              error={!!buttonLabelErrorTxt}
              helperText={buttonLabelErrorTxt}
              placeholder="Take bearing"
              onChange={e =>
                validateAndUpdateButtonLabelText(
                  e.target.value,
                  updateButtonLabel
                )
              }
            />
          </SimpleFieldWrapper>
        </Grid>
      </Grid>
    </BaseFieldEditor>
  );
};
