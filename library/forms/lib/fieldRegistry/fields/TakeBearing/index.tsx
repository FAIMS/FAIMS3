// SPDX-License-Identifier: Apache-2.0

/*
 * TakeBearing Component
 * Captures a compass bearing in degrees (0–360) and stores it as a plain number.
 *
 * Case A (hardware compass available):
 *   1. 'Take bearing' button starts listening to the device compass and shows a
 *      live animated compass dial + real-time bearing readout (with Cancel).
 *   2. 'Confirm' locks the rounded bearing into the field.
 *   3. Captured status display shows the bearing with an 'Update bearing' button
 *      to re-enter the live capture flow (or cancel to keep the previous value).
 *
 * Case B (no hardware compass):
 *   Shows a warning icon/message and a validated manual input (0–360°) with
 *   Clear and Submit controls. Submitting shows the same captured status display.
 */

import {BaseFieldParametersSchema} from '@faims3/data-model';
import CheckIcon from '@mui/icons-material/Check';
import CloseIcon from '@mui/icons-material/Close';
import ExploreIcon from '@mui/icons-material/Explore';
import RefreshIcon from '@mui/icons-material/Refresh';
import RestartAltIcon from '@mui/icons-material/RestartAlt';
import {
  Alert,
  Box,
  Button,
  InputAdornment,
  Link,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import {useTheme} from '@mui/material/styles';
import React, {useEffect, useState} from 'react';
import {z} from 'zod';
import {FullFieldProps} from '../../../formModule/types';
import {
  requestWebCompassPermission,
  useCompassAvailability,
} from '../../../hooks/useCompassAvailability';
import {useDeviceHeading} from '../../../hooks/useDeviceHeading';
import {
  DataViewFieldRender,
  EmptyResponsePlaceholder,
} from '../../../rendering/fields';
import {FieldInfo} from '../../types';
import FieldWrapper from '../wrappers/FieldWrapper';
import {
  bearingToCardinalLabel,
  formatBearing,
  formatBearingViewValue,
  formatBearingWithCardinal,
  MAX_BEARING_PRECISION,
  MIN_BEARING_PRECISION,
  parseManualBearing,
  resolveBearingPrecision,
  roundBearing,
} from './bearingUtils';
import {BearingDirectionArrow, CompassDial} from './CompassDial';

// ============================================================================
// Types & Schema
// ============================================================================

export const TakeBearingFieldPropsSchema = BaseFieldParametersSchema.extend({
  /** Number of decimal places to round captured bearings to (0–3). Defaults to 0. */
  precision: z
    .number()
    .int()
    .min(MIN_BEARING_PRECISION)
    .max(MAX_BEARING_PRECISION)
    .optional()
    .default(0),
  /** Optional custom label for the initial 'Take bearing' button. */
  buttonLabelText: z.string().optional(),
});

export type TakeBearingFieldProps = z.infer<typeof TakeBearingFieldPropsSchema>;
type FieldProps = TakeBearingFieldProps & FullFieldProps;

/** How long to wait in live capture before offering manual fallback. */
const COMPASS_NO_SIGNAL_TIMEOUT_MS = 3000;

// ============================================================================
// Sub-Components
// ============================================================================

interface CompassCapturePanelProps {
  precision: number;
  disabled?: boolean;
  onConfirm: (bearing: number) => void;
  onCancel: () => void;
  onFallbackToManual: () => void;
}

/**
 * Mounted ONLY while actively listening to the device compass so sensor
 * subscriptions via `useDeviceHeading` start on 'Take bearing' and stop on
 * Confirm, Cancel, or unmount.
 */
const CompassCapturePanel = ({
  precision,
  disabled,
  onConfirm,
  onCancel,
  onFallbackToManual,
}: CompassCapturePanelProps) => {
  const theme = useTheme();
  const {headingDeg, reference} = useDeviceHeading();
  const [signalTimedOut, setSignalTimedOut] = useState(false);

  useEffect(() => {
    if (headingDeg !== null) {
      setSignalTimedOut(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setSignalTimedOut(true);
    }, COMPASS_NO_SIGNAL_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [headingDeg]);

  const roundedLiveHeading =
    headingDeg !== null ? roundBearing(headingDeg, precision) : null;

  const referenceLabel =
    reference === 'true'
      ? 'True North'
      : reference === 'magnetic'
        ? 'Magnetic North'
        : null;

  return (
    <Paper
      variant="outlined"
      sx={{
        p: 2.5,
        mt: 1.5,
        backgroundColor: theme.palette.grey[50],
        maxWidth: {xs: '100%', md: '400px'},
      }}
    >
      <Stack spacing={2} sx={{alignItems: 'center'}}>
        <CompassDial bearingDeg={headingDeg} size={152} animated />

        <Box sx={{textAlign: 'center'}}>
          {roundedLiveHeading !== null ? (
            <>
              <Typography
                variant="h5"
                component="div"
                sx={{fontWeight: 700, fontVariantNumeric: 'tabular-nums'}}
                data-testid="live-bearing-readout"
              >
                {formatBearingWithCardinal(roundedLiveHeading, precision)}
              </Typography>
              {referenceLabel && (
                <Typography variant="caption" color="text.secondary">
                  {referenceLabel}
                </Typography>
              )}
            </>
          ) : (
            <Typography variant="body2" color="text.secondary">
              Listening for compass bearing…
            </Typography>
          )}
        </Box>

        {signalTimedOut && headingDeg === null && (
          <Alert
            severity="warning"
            sx={{width: '100%'}}
            action={
              <Button color="inherit" size="small" onClick={onFallbackToManual}>
                Manual
              </Button>
            }
          >
            No compass reading received. You can enter a bearing manually.
          </Alert>
        )}

        <Stack
          direction="row"
          spacing={1.5}
          sx={{width: '100%', justifyContent: 'center'}}
        >
          <Button
            variant="contained"
            color="primary"
            disabled={disabled || roundedLiveHeading === null}
            onClick={() => {
              if (roundedLiveHeading !== null) {
                onConfirm(roundedLiveHeading);
              }
            }}
            startIcon={<CheckIcon />}
            sx={{
              flex: 1,
              minHeight: '42px',
              fontWeight: 600,
              textTransform: 'none',
            }}
          >
            Confirm
          </Button>
          <Button
            variant="outlined"
            color="inherit"
            onClick={onCancel}
            startIcon={<CloseIcon />}
            sx={{
              flex: 1,
              minHeight: '42px',
              fontWeight: 600,
              textTransform: 'none',
            }}
          >
            Cancel
          </Button>
        </Stack>
      </Stack>
    </Paper>
  );
};

interface BearingStatusDisplayProps {
  bearing: number;
  precision: number;
  disabled?: boolean;
  onUpdate: () => void;
  onClear: () => void;
}

/**
 * Shared captured-bearing status card displayed in both Case A and Case B
 * once a bearing has been confirmed or submitted.
 */
const BearingStatusDisplay = ({
  bearing,
  precision,
  disabled,
  onUpdate,
  onClear,
}: BearingStatusDisplayProps) => {
  const theme = useTheme();

  return (
    <Paper
      variant="outlined"
      sx={{
        p: 2,
        mt: 1.5,
        backgroundColor: theme.palette.grey[50],
        maxWidth: {xs: '100%', md: '400px'},
      }}
      data-testid="bearing-status-display"
    >
      <Stack direction="row" spacing={2} sx={{alignItems: 'center'}}>
        <CompassDial bearingDeg={bearing} size={56} animated={false} />
        <Box sx={{flex: 1, minWidth: 0}}>
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{display: 'block'}}
          >
            Captured bearing
          </Typography>
          <Stack
            direction="row"
            spacing={0.75}
            sx={{alignItems: 'center', flexWrap: 'wrap'}}
          >
            <BearingDirectionArrow bearingDeg={bearing} size={20} />
            <Typography
              variant="h6"
              component="div"
              sx={{fontWeight: 700, fontVariantNumeric: 'tabular-nums'}}
              data-testid="captured-bearing-value"
            >
              {formatBearing(bearing, precision)}{' '}
              <Typography
                component="span"
                variant="body1"
                color="text.secondary"
                sx={{fontWeight: 600}}
              >
                {bearingToCardinalLabel(bearing)}
              </Typography>
            </Typography>
          </Stack>
        </Box>
      </Stack>

      <Stack direction="row" spacing={1.5} sx={{mt: 2, alignItems: 'center'}}>
        <Button
          variant="outlined"
          color="primary"
          disabled={disabled}
          onClick={onUpdate}
          startIcon={<RefreshIcon />}
          sx={{
            minHeight: '40px',
            fontWeight: 600,
            textTransform: 'none',
          }}
        >
          Update bearing
        </Button>

        {!disabled && (
          <Link
            component="button"
            type="button"
            underline="hover"
            onClick={onClear}
            sx={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 0.5,
              cursor: 'pointer',
              color: theme.palette.text.secondary,
              fontSize: 14,
            }}
          >
            <RestartAltIcon sx={{fontSize: 18}} />
            Clear
          </Link>
        )}
      </Stack>
    </Paper>
  );
};

interface ManualBearingInputProps {
  precision: number;
  initialBearing: number | null;
  disabled?: boolean;
  showCancel: boolean;
  onSubmit: (bearing: number) => void;
  onClear: () => void;
  onCancel: () => void;
}

/**
 * Case B manual entry panel when the device has no hardware compass.
 */
const ManualBearingInput = ({
  precision,
  initialBearing,
  disabled,
  showCancel,
  onSubmit,
  onClear,
  onCancel,
}: ManualBearingInputProps) => {
  const [inputValue, setInputValue] = useState<string>(
    initialBearing !== null ? String(initialBearing) : ''
  );
  const [inputError, setInputError] = useState<string | null>(null);

  const step =
    precision === 0 ? 1 : Number((1 / 10 ** precision).toFixed(precision));

  const handleInputChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const next = event.target.value;
    setInputValue(next);
    if (next.trim() === '') {
      setInputError(null);
      return;
    }
    const result = parseManualBearing(next, precision);
    setInputError(result.valid ? null : result.error);
  };

  const handleSubmit = () => {
    const result = parseManualBearing(inputValue, precision);
    if (!result.valid) {
      setInputError(result.error);
      return;
    }
    setInputError(null);
    onSubmit(result.value);
  };

  const handleClear = () => {
    setInputValue('');
    setInputError(null);
    onClear();
  };

  const parsedPreview =
    inputValue.trim() !== '' ? parseManualBearing(inputValue, precision) : null;
  const canSubmit = !disabled && parsedPreview !== null && parsedPreview.valid;

  return (
    <Stack spacing={1.5} sx={{mt: 1.5, maxWidth: {xs: '100%', md: '400px'}}}>
      <Alert severity="warning" data-testid="no-compass-warning">
        No hardware compass detected on this device. Enter a bearing manually
        (0–360°).
      </Alert>

      <TextField
        label="Bearing (0–360°)"
        type="number"
        value={inputValue}
        onChange={handleInputChange}
        onKeyDown={event => {
          if (event.key === 'Enter' && canSubmit) {
            event.preventDefault();
            handleSubmit();
          }
        }}
        disabled={disabled}
        error={Boolean(inputError)}
        helperText={
          inputError ??
          (precision === 0
            ? 'Enter whole degrees from 0 to 360'
            : `Enter degrees from 0 to 360 (rounded to ${precision} decimal ${precision === 1 ? 'place' : 'places'})`)
        }
        variant="outlined"
        size="small"
        fullWidth
        slotProps={{
          htmlInput: {
            min: 0,
            max: 360,
            step,
            'aria-label': 'Manual bearing in degrees',
          },
          input: {
            endAdornment: <InputAdornment position="end">°</InputAdornment>,
          },
        }}
      />

      <Stack direction="row" spacing={1.5}>
        <Button
          variant="contained"
          color="primary"
          disabled={!canSubmit}
          onClick={handleSubmit}
          startIcon={<CheckIcon />}
          sx={{
            minHeight: '40px',
            fontWeight: 600,
            textTransform: 'none',
          }}
        >
          Submit
        </Button>
        <Button
          variant="outlined"
          color="inherit"
          disabled={disabled || inputValue === ''}
          onClick={handleClear}
          startIcon={<RestartAltIcon />}
          sx={{
            minHeight: '40px',
            fontWeight: 600,
            textTransform: 'none',
          }}
        >
          Clear
        </Button>
        {showCancel && (
          <Button
            variant="text"
            color="inherit"
            onClick={onCancel}
            startIcon={<CloseIcon />}
            sx={{
              minHeight: '40px',
              fontWeight: 600,
              textTransform: 'none',
            }}
          >
            Cancel
          </Button>
        )}
      </Stack>
    </Stack>
  );
};

// ============================================================================
// Main Component
// ============================================================================

export const TakeBearing = (props: FieldProps) => {
  const {
    label,
    buttonLabelText,
    helperText,
    required,
    advancedHelperText,
    disabled,
    state,
    setFieldData,
    handleBlur,
  } = props;

  const precision = resolveBearingPrecision(props.precision);
  const buttonLabel = buttonLabelText?.trim() || 'Take bearing';

  const rawValue = state.value?.data;
  const capturedBearing =
    typeof rawValue === 'number' && Number.isFinite(rawValue) ? rawValue : null;

  const availability = useCompassAvailability();
  const [forcedManual, setForcedManual] = useState(false);
  const [isCapturing, setIsCapturing] = useState(false);
  const [isEditingManual, setIsEditingManual] = useState(false);

  const hasHardwareCompass = availability !== 'unavailable' && !forcedManual;

  const startCompassCapture = () => {
    // Request iOS Safari DeviceOrientation permission synchronously in the click gesture.
    void requestWebCompassPermission().then(result => {
      if (result === 'denied') {
        setIsCapturing(false);
        setForcedManual(true);
        setIsEditingManual(true);
      }
    });
    setIsCapturing(true);
  };

  const handleConfirmBearing = (bearing: number) => {
    setFieldData(bearing);
    handleBlur();
    setIsCapturing(false);
    setIsEditingManual(false);
  };

  const handleClearBearing = () => {
    setFieldData(null);
    handleBlur();
    setIsCapturing(false);
    setIsEditingManual(false);
  };

  const handleUpdateClick = () => {
    if (hasHardwareCompass) {
      startCompassCapture();
    } else {
      setIsEditingManual(true);
    }
  };

  const renderContent = () => {
    // Case A: active live compass capture
    if (hasHardwareCompass && isCapturing) {
      return (
        <CompassCapturePanel
          precision={precision}
          disabled={disabled}
          onConfirm={handleConfirmBearing}
          onCancel={() => setIsCapturing(false)}
          onFallbackToManual={() => {
            setIsCapturing(false);
            setForcedManual(true);
            setIsEditingManual(true);
          }}
        />
      );
    }

    // Captured bearing status display (shared across Case A and Case B)
    if (capturedBearing !== null && !isEditingManual) {
      return (
        <BearingStatusDisplay
          bearing={capturedBearing}
          precision={precision}
          disabled={disabled}
          onUpdate={handleUpdateClick}
          onClear={handleClearBearing}
        />
      );
    }

    // Case B: no hardware compass (or user switched to manual fallback)
    if (!hasHardwareCompass) {
      return (
        <ManualBearingInput
          precision={precision}
          initialBearing={capturedBearing}
          disabled={disabled}
          showCancel={capturedBearing !== null}
          onSubmit={handleConfirmBearing}
          onClear={() => {
            if (capturedBearing !== null) {
              setFieldData(null);
              handleBlur();
            }
          }}
          onCancel={() => setIsEditingManual(false)}
        />
      );
    }

    // Case A initial state: clear 'Take bearing' button
    return (
      <Box sx={{mt: 1.5}}>
        <Button
          variant="contained"
          color="primary"
          disabled={disabled}
          onClick={startCompassCapture}
          startIcon={<ExploreIcon />}
          sx={{
            width: {xs: '100%', md: '350px'},
            padding: '10px 20px',
            minHeight: '44px',
            fontSize: '14px',
            fontWeight: 600,
            borderRadius: '8px',
            boxShadow: '0px 2px 6px rgba(0, 0, 0, 0.15)',
            textTransform: 'none',
            whiteSpace: 'normal',
            wordWrap: 'break-word',
            '&:hover': {
              boxShadow: '0px 4px 10px rgba(0, 0, 0, 0.2)',
            },
          }}
        >
          {buttonLabel}
        </Button>
      </Box>
    );
  };

  return (
    <FieldWrapper
      heading={label}
      subheading={helperText}
      required={required}
      advancedHelperText={advancedHelperText}
      errors={props.state.meta.errors as unknown as string[]}
    >
      {renderContent()}
    </FieldWrapper>
  );
};

// ============================================================================
// View Renderer
// ============================================================================

const TakeBearingRenderer: DataViewFieldRender = props => {
  const formatted = formatBearingViewValue(props.value);
  if (formatted === null) {
    return <EmptyResponsePlaceholder />;
  }
  const numeric = Number(props.value);
  return (
    <Stack direction="row" spacing={0.75} sx={{alignItems: 'center'}}>
      <BearingDirectionArrow bearingDeg={numeric} size={18} />
      <Typography variant="body1">{formatted}</Typography>
    </Stack>
  );
};

// ============================================================================
// Value Schema
// ============================================================================

/**
 * Validate a compass bearing stored as a plain number in [0, 360].
 * FormValidation wraps optional fields with `.nullable().optional()`.
 */
const valueSchema = (_props: TakeBearingFieldProps) =>
  z
    .number({
      error: 'Please enter a valid bearing between 0 and 360',
    })
    .min(0, {message: 'Bearing must be between 0 and 360'})
    .max(360, {message: 'Bearing must be between 0 and 360'});

// ============================================================================
// Field Registration
// ============================================================================

export const takeBearingFieldSpec: FieldInfo<FieldProps> = {
  namespace: 'faims-custom',
  name: 'TakeBearing',
  returns: 'faims-core::Number',
  component: TakeBearing,
  fieldPropsSchema: TakeBearingFieldPropsSchema,
  fieldDataSchemaFunction: valueSchema,
  view: {
    component: TakeBearingRenderer,
    config: {},
    attributes: {singleColumn: false},
  },
};
