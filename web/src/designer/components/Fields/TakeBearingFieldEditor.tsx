// SPDX-License-Identifier: Apache-2.0

import {TakeBearingFieldProps} from '@faims3/forms';
import InfoIcon from '@mui/icons-material/Info';
import {
  Box,
  Checkbox,
  FormControl,
  FormControlLabel,
  Grid,
  MenuItem,
  Select,
  Tooltip,
} from '@mui/material';
import {withUpdatedField} from '../../features/fields/shared/updateField';
import {useAppDispatch, useAppSelector} from '../../state/hooks';
import {fieldUpdated} from '../../store/slices/uiSpec';
import {designerInfoIconSx} from '../designer-style';
import {BaseFieldEditor} from './BaseFieldEditor';
import {ButtonLabelField} from './ButtonLabelField';
import {SimpleFieldWrapper} from './SimpleFieldWrapper';

const PRECISION_OPTIONS = [
  {value: 0, label: '0 — Whole degrees (e.g. 142°)'},
  {value: 1, label: '1 — Tenths of a degree (e.g. 142.5°)'},
  {value: 2, label: '2 — Hundredths of a degree (e.g. 142.53°)'},
  {value: 3, label: '3 — Thousandths of a degree (e.g. 142.531°)'},
] as const;

/**
 * Compass bearing capture field editor: precision (decimal places) dropdown,
 * optional custom button label, and manual-override toggle, plus standard
 * {@link BaseFieldEditor} props.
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
      ? Math.min(3, Math.max(0, params.precision))
      : 0;
  const buttonLabelText = params.buttonLabelText ?? '';
  const allowManualOverride = params.allowManualOverride !== false;

  const updatePrecision = (nextPrecision: number) => {
    const newField = withUpdatedField(field, nextField => {
      nextField['component-parameters'].precision = nextPrecision;
    });
    dispatch(fieldUpdated({fieldName, newField}));
  };

  const updateAllowManualOverride = (checked: boolean) => {
    const newField = withUpdatedField(field, nextField => {
      nextField['component-parameters'].allowManualOverride = checked;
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
          <ButtonLabelField
            value={buttonLabelText}
            helperText="Custom text for the capture button. Defaults to 'Take bearing' if empty."
            placeholder="Take bearing"
            onChange={updateButtonLabel}
          />
        </Grid>

        <Grid size={{xs: 12}}>
          <FormControlLabel
            control={
              <Checkbox
                checked={allowManualOverride}
                onChange={e => updateAllowManualOverride(e.target.checked)}
              />
            }
            label={
              <Box
                component="span"
                sx={{display: 'flex', alignItems: 'center', gap: 0.5}}
              >
                Allow manual override
                <Tooltip title="When a device compass is available, allow users to enter a bearing manually instead.">
                  <InfoIcon sx={designerInfoIconSx} />
                </Tooltip>
              </Box>
            }
          />
        </Grid>
      </Grid>
    </BaseFieldEditor>
  );
};
