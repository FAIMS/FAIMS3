// SPDX-License-Identifier: Apache-2.0
import {GPSTrackFieldProps} from '@faims3/forms';
import {FormControlLabel, Grid, Switch, TextField} from '@mui/material';
import {useTextFieldLengthLimit} from '@/hooks/use-input-char-limit';
import {withUpdatedField} from '../../features/fields/shared/updateField';
import {useAppDispatch, useAppSelector} from '../../state/hooks';
import {fieldUpdated} from '../../store/slices/uiSpec';
import DebouncedTextField from '../debounced-text-field';
import {BaseFieldEditor} from './BaseFieldEditor';
import {SimpleFieldWrapper} from './SimpleFieldWrapper';

const MAX_NUM_CHARACTERS_BUTTON_LENGTH = 40;
const MIN_REFRESH_RATE_SECONDS = 1;
const MAX_REFRESH_RATE_SECONDS = 3600;
const MIN_SAVE_INTERVAL_SECONDS = 5;
const MAX_SAVE_INTERVAL_SECONDS = 3600;

/**
 * Designer property editor for `GPSTrack`: configures sampling refresh rate,
 * real-time auto-save interval, minimum distance filter, high accuracy, and
 * custom button label.
 */
export const GPSTrackFieldEditor = ({fieldName}: {fieldName: string}) => {
  const field = useAppSelector(
    state => state.notebook.uiSpec.present.fields[fieldName]
  );
  const dispatch = useAppDispatch();

  const params = field[
    'component-parameters'
  ] as unknown as Partial<GPSTrackFieldProps>;

  const buttonLabelText = params.buttonLabelText ?? '';
  const refreshRateSeconds = params.refreshRateSeconds ?? 5;
  const saveIntervalSeconds = params.saveIntervalSeconds ?? 30;
  const minDistanceMeters = params.minDistanceMeters ?? 0;
  const enableHighAccuracy = params.enableHighAccuracy ?? true;

  const updateParam = (
    updater: (nextParams: Record<string, unknown>) => void
  ) => {
    const newField = withUpdatedField(field, nextField => {
      updater(nextField['component-parameters'] as Record<string, unknown>);
    });
    dispatch(fieldUpdated({fieldName, newField}));
  };

  const updateButtonLabel = (value: string) => {
    updateParam(nextParams => {
      if (value.trim()) {
        nextParams.buttonLabelText = value;
      } else {
        delete nextParams.buttonLabelText;
      }
    });
  };

  const handleRefreshRateChange = (raw: string) => {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.min(
      MAX_REFRESH_RATE_SECONDS,
      Math.max(MIN_REFRESH_RATE_SECONDS, Math.round(parsed))
    );
    updateParam(nextParams => {
      nextParams.refreshRateSeconds = clamped;
    });
  };

  const handleSaveIntervalChange = (raw: string) => {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.min(
      MAX_SAVE_INTERVAL_SECONDS,
      Math.max(MIN_SAVE_INTERVAL_SECONDS, Math.round(parsed))
    );
    updateParam(nextParams => {
      nextParams.saveIntervalSeconds = clamped;
    });
  };

  const handleMinDistanceChange = (raw: string) => {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.max(0, parsed);
    updateParam(nextParams => {
      nextParams.minDistanceMeters = clamped;
    });
  };

  const handleHighAccuracyChange = (checked: boolean) => {
    updateParam(nextParams => {
      nextParams.enableHighAccuracy = checked;
    });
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
            heading="Refresh Rate (seconds)"
            helperText="How often to sample GPS coordinates (1–3600s)."
          >
            <TextField
              type="number"
              variant="outlined"
              size="small"
              fullWidth
              value={refreshRateSeconds}
              slotProps={{
                htmlInput: {
                  min: MIN_REFRESH_RATE_SECONDS,
                  max: MAX_REFRESH_RATE_SECONDS,
                  step: 1,
                  'aria-label': 'Refresh Rate (seconds)',
                },
              }}
              onChange={e => handleRefreshRateChange(e.target.value)}
            />
          </SimpleFieldWrapper>
        </Grid>

        <Grid size={{xs: 12, sm: 6}}>
          <SimpleFieldWrapper
            heading="Auto-Save Interval (seconds)"
            helperText="How often accumulated points save for real-time sync (5–3600s)."
          >
            <TextField
              type="number"
              variant="outlined"
              size="small"
              fullWidth
              value={saveIntervalSeconds}
              slotProps={{
                htmlInput: {
                  min: MIN_SAVE_INTERVAL_SECONDS,
                  max: MAX_SAVE_INTERVAL_SECONDS,
                  step: 1,
                  'aria-label': 'Auto-Save Interval (seconds)',
                },
              }}
              onChange={e => handleSaveIntervalChange(e.target.value)}
            />
          </SimpleFieldWrapper>
        </Grid>

        <Grid size={{xs: 12, sm: 6}}>
          <SimpleFieldWrapper
            heading="Minimum Distance Filter (meters)"
            helperText="Ignore samples closer than this distance to the previous point (0 = record every sample)."
          >
            <TextField
              type="number"
              variant="outlined"
              size="small"
              fullWidth
              value={minDistanceMeters}
              slotProps={{
                htmlInput: {
                  min: 0,
                  step: 1,
                  'aria-label': 'Minimum Distance Filter (meters)',
                },
              }}
              onChange={e => handleMinDistanceChange(e.target.value)}
            />
          </SimpleFieldWrapper>
        </Grid>

        <Grid size={{xs: 12, sm: 6}}>
          <SimpleFieldWrapper
            heading="Button Label Text"
            helperText="Custom text for the start button. If empty, a default label is used."
          >
            <DebouncedTextField
              variant="outlined"
              label=""
              value={buttonLabelValue}
              error={!!buttonLabelErrorTxt}
              helperText={buttonLabelErrorTxt}
              placeholder="Leave empty for default label"
              onChange={e =>
                validateAndUpdateButtonLabelText(
                  e.target.value,
                  updateButtonLabel
                )
              }
            />
          </SimpleFieldWrapper>
        </Grid>

        <Grid size={{xs: 12}}>
          <FormControlLabel
            control={
              <Switch
                checked={enableHighAccuracy}
                onChange={e => handleHighAccuracyChange(e.target.checked)}
              />
            }
            label="Enable high-accuracy GPS (uses more battery)"
          />
        </Grid>
      </Grid>
    </BaseFieldEditor>
  );
};
