// SPDX-License-Identifier: Apache-2.0
import {
  DEFAULT_GPS_MAX_POINTS,
  DEFAULT_GPS_MIN_DISTANCE_METERS,
  DEFAULT_GPS_REFRESH_RATE_SECONDS,
  DEFAULT_GPS_SAVE_INTERVAL_SECONDS,
  MAX_GPS_REFRESH_RATE_SECONDS,
  MAX_GPS_SAVE_INTERVAL_SECONDS,
  MIN_GPS_MAX_POINTS,
  MIN_GPS_REFRESH_RATE_SECONDS,
  MIN_GPS_SAVE_INTERVAL_SECONDS,
  type GPSTrackFieldProps,
} from '@faims3/forms';
import {FormControlLabel, Grid, Switch, TextField} from '@mui/material';
import {useState} from 'react';
import {config} from '../../buildconfig';
import {withUpdatedField} from '../../features/fields/shared/updateField';
import {useAppDispatch, useAppSelector} from '../../state/hooks';
import {fieldUpdated} from '../../store/slices/uiSpec';
import {BaseFieldEditor} from './BaseFieldEditor';
import {ButtonLabelField} from './ButtonLabelField';
import {SimpleFieldWrapper} from './SimpleFieldWrapper';

interface NumberSettingProps {
  label: string;
  value: number;
  min: number;
  max?: number;
  integer?: boolean;
  onCommit: (value: number) => void;
}

/**
 * Number input that keeps what is typed until it loses focus. Limiting the
 * value on each keystroke would change it part way through: with a minimum of
 * 5, typing 120 would give 520.
 */
const NumberSetting = ({
  label,
  value,
  min,
  max = Infinity,
  integer = false,
  onCommit,
}: NumberSettingProps) => {
  const [draft, setDraft] = useState<string | null>(null);

  const commit = (raw: string, shouldClamp: boolean) => {
    if (raw.trim() === '') return;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return;
    if (!shouldClamp && (parsed < min || parsed > max)) return;
    const next = Math.min(
      max,
      Math.max(min, integer ? Math.round(parsed) : parsed)
    );
    if (next !== value) onCommit(next);
  };

  return (
    <TextField
      type="number"
      variant="outlined"
      size="small"
      fullWidth
      value={draft ?? value}
      slotProps={{
        htmlInput: {
          min,
          max: Number.isFinite(max) ? max : undefined,
          step: 1,
          'aria-label': label,
        },
      }}
      onChange={e => {
        setDraft(e.target.value);
        commit(e.target.value, false);
      }}
      onBlur={() => {
        if (draft !== null) commit(draft, true);
        setDraft(null);
      }}
    />
  );
};

/**
 * Designer property editor for `GPSTrack`: configures sampling refresh rate,
 * real-time auto-save interval, minimum distance filter, point limit, high
 * accuracy, and custom button label.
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
  const refreshRateSeconds =
    params.refreshRateSeconds ?? DEFAULT_GPS_REFRESH_RATE_SECONDS;
  const saveIntervalSeconds =
    params.saveIntervalSeconds ?? DEFAULT_GPS_SAVE_INTERVAL_SECONDS;
  const minDistanceMeters =
    params.minDistanceMeters ?? DEFAULT_GPS_MIN_DISTANCE_METERS;
  // The app applies this cap too, so show the limit collectors will get
  const maxPointsCap = config.gpsTrackMaxPoints;
  const maxPoints = Math.min(
    params.maxPoints ?? DEFAULT_GPS_MAX_POINTS,
    maxPointsCap
  );
  const maxHours = Number(((maxPoints * refreshRateSeconds) / 3600).toFixed(1));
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

  const handleHighAccuracyChange = (checked: boolean) => {
    updateParam(nextParams => {
      nextParams.enableHighAccuracy = checked;
    });
  };

  return (
    <BaseFieldEditor fieldName={fieldName}>
      <Grid container spacing={2}>
        <Grid size={{xs: 12, sm: 6}}>
          <SimpleFieldWrapper
            heading="Refresh Rate (seconds)"
            helperText={`How often to sample GPS coordinates (${MIN_GPS_REFRESH_RATE_SECONDS}–${MAX_GPS_REFRESH_RATE_SECONDS}s).`}
          >
            <NumberSetting
              label="Refresh Rate (seconds)"
              value={refreshRateSeconds}
              min={MIN_GPS_REFRESH_RATE_SECONDS}
              max={MAX_GPS_REFRESH_RATE_SECONDS}
              integer
              onCommit={value =>
                updateParam(nextParams => {
                  nextParams.refreshRateSeconds = value;
                })
              }
            />
          </SimpleFieldWrapper>
        </Grid>

        <Grid size={{xs: 12, sm: 6}}>
          <SimpleFieldWrapper
            heading="Auto-Save Interval (seconds)"
            helperText={`How often accumulated points save for real-time sync (${MIN_GPS_SAVE_INTERVAL_SECONDS}–${MAX_GPS_SAVE_INTERVAL_SECONDS}s).`}
          >
            <NumberSetting
              label="Auto-Save Interval (seconds)"
              value={saveIntervalSeconds}
              min={MIN_GPS_SAVE_INTERVAL_SECONDS}
              max={MAX_GPS_SAVE_INTERVAL_SECONDS}
              integer
              onCommit={value =>
                updateParam(nextParams => {
                  nextParams.saveIntervalSeconds = value;
                })
              }
            />
          </SimpleFieldWrapper>
        </Grid>

        <Grid size={{xs: 12, sm: 6}}>
          <SimpleFieldWrapper
            heading="Minimum Distance Filter (meters)"
            helperText="Ignore samples closer than this distance to the previous point (0 = record every sample)."
          >
            <NumberSetting
              label="Minimum Distance Filter (meters)"
              value={minDistanceMeters}
              min={0}
              onCommit={value =>
                updateParam(nextParams => {
                  nextParams.minDistanceMeters = value;
                })
              }
            />
          </SimpleFieldWrapper>
        </Grid>

        <Grid size={{xs: 12, sm: 6}}>
          <SimpleFieldWrapper
            heading="Maximum Points"
            helperText={`Recording stops at this many points (${MIN_GPS_MAX_POINTS}–${maxPointsCap.toLocaleString()}), with a warning at 90%. At this refresh rate, that is at least ${maxHours} hours. Large tracks use more storage and sync slowly.`}
          >
            <NumberSetting
              label="Maximum Points"
              value={maxPoints}
              min={MIN_GPS_MAX_POINTS}
              max={maxPointsCap}
              integer
              onCommit={value =>
                updateParam(nextParams => {
                  nextParams.maxPoints = value;
                })
              }
            />
          </SimpleFieldWrapper>
        </Grid>

        <Grid size={{xs: 12, sm: 6}}>
          <ButtonLabelField
            value={buttonLabelText}
            helperText="Custom text for the start button. If empty, a default label is used."
            placeholder="Leave empty for default label"
            onChange={updateButtonLabel}
          />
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
