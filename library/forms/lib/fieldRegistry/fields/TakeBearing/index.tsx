// SPDX-License-Identifier: Apache-2.0

/*
 * TakeBearing Component
 * Captures a compass bearing in degrees (0–360) and stores it as a structured
 * `BearingValue` JSON object (`{value, source, type}`).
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
 *
 * Case C (hardware compass present, but permission denied or no signal):
 *   Shows the manual input with a reason-specific message and keeps the
 *   'Use device compass' button so the user can retry at any time.
 *
 * In every case 'Clear' empties the field and returns to the action button.
 */

import {Capacitor} from '@capacitor/core';
import {
  BaseFieldParametersSchema,
  type BearingSource,
  type BearingType,
  type BearingValue,
  BearingValueSchema,
  bearingValueForTemplate,
  bearingValueMapper,
  extractBearingNumber,
} from '@faims3/data-model';
import CheckIcon from '@mui/icons-material/Check';
import CloseIcon from '@mui/icons-material/Close';
import EditIcon from '@mui/icons-material/Edit';
import ExploreIcon from '@mui/icons-material/Explore';
import RefreshIcon from '@mui/icons-material/Refresh';
import RestartAltIcon from '@mui/icons-material/RestartAlt';
import {
  Alert,
  Box,
  Button,
  InputAdornment,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import type {SxProps, Theme} from '@mui/material/styles';
import React, {useEffect, useRef, useState} from 'react';
import {z} from 'zod';
import {FullFieldProps} from '../../../formModule/types';
import {
  type CompassCaptureFallback,
  requestWebCompassPermission,
  setCompassCaptureFallback,
  useCompassAvailability,
  useCompassCaptureFallback,
  writeCachedCompassAvailability,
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
  /** Allow users with a hardware compass to switch to manual bearing entry. Defaults to true. */
  allowManualOverride: z.boolean().optional().default(true),
});

export type TakeBearingFieldProps = z.infer<typeof TakeBearingFieldPropsSchema>;
type FieldProps = TakeBearingFieldProps & FullFieldProps;

/**
 * How long to wait for a reading before falling back to manual entry. Counted
 * from when the sensors start, so it excludes any permission prompt.
 */
export const COMPASS_NO_SIGNAL_TIMEOUT_MS = 1000;

// ============================================================================
// Shared Styles
// ============================================================================

const statusCardSx: SxProps<Theme> = theme => ({
  mt: 1.5,
  backgroundColor: theme.palette.grey[50],
  maxWidth: {xs: '100%', md: '400px'},
});

const actionButtonSx: SxProps<Theme> = {
  minHeight: '40px',
  fontWeight: 600,
  textTransform: 'none',
};

const captureActionButtonSx: SxProps<Theme> = {
  flex: 1,
  minHeight: '42px',
  fontWeight: 600,
  textTransform: 'none',
};

// ============================================================================
// Sub-Components
// ============================================================================

/** Why manual entry is shown when the user did not choose it. */
type ManualEntryReason = CompassCaptureFallback | 'no-hardware';

interface CompassCapturePanelProps {
  precision: number;
  disabled?: boolean;
  permissionPending?: boolean;
  allowManualOverride: boolean;
  onConfirm: (bearing: number, type: BearingType) => void;
  onCancel: () => void;
  onEnterManually: () => void;
  onSignal: () => void;
  onFallbackToManual: (reason: ManualEntryReason) => void;
}

/**
 * Mounted ONLY while actively listening to the device compass so sensor
 * subscriptions via `useDeviceHeading` start on 'Take bearing' and stop on
 * Confirm, Cancel, or unmount.
 */
const CompassCapturePanel = ({
  precision,
  disabled,
  permissionPending = false,
  allowManualOverride,
  onConfirm,
  onCancel,
  onEnterManually,
  onSignal,
  onFallbackToManual,
}: CompassCapturePanelProps) => {
  const {headingDeg, reference, status} = useDeviceHeading();
  const hasSignal = headingDeg !== null;
  const onSignalRef = useRef(onSignal);
  onSignalRef.current = onSignal;
  const onFallbackToManualRef = useRef(onFallbackToManual);
  onFallbackToManualRef.current = onFallbackToManual;

  useEffect(() => {
    if (hasSignal) {
      onSignalRef.current();
      return;
    }
    if (permissionPending || status === 'starting') {
      return;
    }
    if (status !== 'listening') {
      onFallbackToManualRef.current(
        status === 'permission-denied'
          ? 'permission-denied'
          : status === 'unavailable'
            ? 'no-hardware'
            : 'no-signal'
      );
      return;
    }
    const timer = window.setTimeout(() => {
      onFallbackToManualRef.current('no-signal');
    }, COMPASS_NO_SIGNAL_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [hasSignal, permissionPending, status]);

  const roundedLiveHeading =
    headingDeg !== null ? roundBearing(headingDeg, precision) : null;

  const referenceLabel =
    reference === 'true'
      ? 'True North'
      : reference === 'magnetic'
        ? 'Magnetic North'
        : null;

  return (
    <Paper variant="outlined" sx={[statusCardSx, {p: 2.5}]}>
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
              {permissionPending || status === 'starting'
                ? 'Starting compass…'
                : 'Listening for compass bearing…'}
            </Typography>
          )}
        </Box>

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
                onConfirm(roundedLiveHeading, reference ?? 'magnetic');
              }
            }}
            startIcon={<CheckIcon />}
            sx={captureActionButtonSx}
          >
            Confirm
          </Button>
          <Button
            variant="outlined"
            color="inherit"
            onClick={onCancel}
            startIcon={<CloseIcon />}
            sx={captureActionButtonSx}
          >
            Cancel
          </Button>
        </Stack>

        {allowManualOverride && (
          <Button
            variant="text"
            size="medium"
            color="primary"
            disabled={disabled}
            onClick={onEnterManually}
            startIcon={<EditIcon />}
            sx={{
              minHeight: '36px',
              fontWeight: 600,
              textTransform: 'none',
            }}
          >
            Enter manually
          </Button>
        )}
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
  return (
    <Paper
      variant="outlined"
      sx={[statusCardSx, {p: 2}]}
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
        </Box>
      </Stack>

      <Stack
        direction="row"
        spacing={1.5}
        useFlexGap
        sx={{mt: 2, alignItems: 'center', flexWrap: 'wrap'}}
      >
        <Button
          variant="outlined"
          color="primary"
          disabled={disabled}
          onClick={onUpdate}
          startIcon={<RefreshIcon />}
          sx={actionButtonSx}
        >
          Update bearing
        </Button>

        {!disabled && (
          <Button
            variant="outlined"
            color="inherit"
            onClick={onClear}
            startIcon={<RestartAltIcon />}
            sx={actionButtonSx}
          >
            Clear
          </Button>
        )}
      </Stack>
    </Paper>
  );
};

/** Explain why the field switched to manual entry and how to recover. */
const ManualEntryWarning = ({reason}: {reason: ManualEntryReason}) => {
  switch (reason) {
    case 'no-hardware':
      return (
        <Alert severity="warning" data-testid="no-compass-warning">
          No hardware compass detected on this device. Enter a bearing manually
          (0–360°).
        </Alert>
      );
    case 'permission-denied':
      return (
        <Alert severity="warning" data-testid="compass-permission-warning">
          Compass access is not allowed. Enter a bearing manually (0–360°), or
          allow{' '}
          {Capacitor.getPlatform() === 'web'
            ? 'motion and orientation access in your browser'
            : 'location access for this app in your device settings'}{' '}
          and try the compass again.
        </Alert>
      );
    case 'no-signal':
      return (
        <Alert severity="warning" data-testid="compass-no-signal-warning">
          No signal received from the device compass. Enter a bearing manually
          (0–360°), or try the compass again.
        </Alert>
      );
  }
};

interface ManualBearingInputProps {
  precision: number;
  initialBearing: number | null;
  disabled?: boolean;
  showCancel: boolean;
  warningReason: ManualEntryReason | null;
  onUseDeviceCompass?: () => void;
  onSubmit: (bearing: number) => void;
  onClear: () => void;
  onCancel: () => void;
}

/**
 * Manual entry panel when the device compass is missing or not usable, or the
 * user chooses to manually override it.
 */
const ManualBearingInput = ({
  precision,
  initialBearing,
  disabled,
  showCancel,
  warningReason,
  onUseDeviceCompass,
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

  const parsedPreview =
    inputValue.trim() !== '' ? parseManualBearing(inputValue, precision) : null;
  const canSubmit = !disabled && parsedPreview !== null && parsedPreview.valid;

  return (
    <Stack spacing={1.5} sx={{mt: 1.5, maxWidth: {xs: '100%', md: '400px'}}}>
      {warningReason && <ManualEntryWarning reason={warningReason} />}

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

      <Stack direction="row" spacing={1.5} useFlexGap sx={{flexWrap: 'wrap'}}>
        <Button
          variant="contained"
          color="primary"
          disabled={!canSubmit}
          onClick={handleSubmit}
          startIcon={<CheckIcon />}
          sx={actionButtonSx}
        >
          Submit
        </Button>
        <Button
          variant="outlined"
          color="inherit"
          disabled={disabled}
          onClick={onClear}
          startIcon={<RestartAltIcon />}
          sx={actionButtonSx}
        >
          Clear
        </Button>
        {showCancel && (
          <Button
            variant="text"
            color="inherit"
            onClick={onCancel}
            startIcon={<CloseIcon />}
            sx={actionButtonSx}
          >
            Cancel
          </Button>
        )}
      </Stack>

      {onUseDeviceCompass && (
        <Box>
          <Button
            variant="outlined"
            color="primary"
            disabled={disabled}
            onClick={onUseDeviceCompass}
            startIcon={<ExploreIcon />}
            sx={actionButtonSx}
          >
            Use device compass
          </Button>
        </Box>
      )}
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
  const allowManualOverride = props.allowManualOverride !== false;

  const rawValue = state.value?.data;
  const capturedBearing = extractBearingNumber(rawValue);

  const availability = useCompassAvailability();
  const captureFallback = useCompassCaptureFallback();
  const [isCapturing, setIsCapturing] = useState(false);
  const [isEditingManual, setIsEditingManual] = useState(false);
  const [isManualOverride, setIsManualOverride] = useState(false);
  // After Clear, show the action button even if the compass is not usable.
  const [isCleared, setIsCleared] = useState(false);
  const [permissionPending, setPermissionPending] = useState(false);

  // Treat 'checking' as unavailable until proven available so non-compass
  // devices go straight to manual entry without flashing live capture.
  const hasHardwareCompass = availability === 'available';
  const warningReason: ManualEntryReason | null = hasHardwareCompass
    ? captureFallback
    : 'no-hardware';

  const fallBackToManual = (reason: ManualEntryReason) => {
    if (reason === 'no-hardware') {
      writeCachedCompassAvailability('unavailable');
    } else {
      setCompassCaptureFallback(reason);
    }
    setIsCapturing(false);
    setIsManualOverride(false);
    setIsEditingManual(true);
  };

  const startCompassCapture = () => {
    setIsManualOverride(false);
    setIsEditingManual(false);
    // Request iOS Safari DeviceOrientation permission synchronously in the click gesture.
    setPermissionPending(true);
    void requestWebCompassPermission().then(result => {
      setPermissionPending(false);
      if (result === 'denied') {
        fallBackToManual('permission-denied');
      }
    });
    setIsCapturing(true);
  };

  const handleConfirmBearing = (
    bearing: number,
    source: BearingSource,
    type: BearingType
  ) => {
    const payload: BearingValue = {
      value: bearing,
      source,
      type,
    };
    setFieldData(payload);
    handleBlur();
    setIsCapturing(false);
    setIsEditingManual(false);
    setIsManualOverride(false);
  };

  const handleClearBearing = () => {
    // Abandoning an unsubmitted entry must not mark an empty field as edited.
    if (rawValue !== null && rawValue !== undefined) {
      setFieldData(null);
      handleBlur();
    }
    setIsCleared(true);
    setIsCapturing(false);
    setIsEditingManual(false);
    setIsManualOverride(false);
  };

  const handleTakeBearingClick = () => {
    if (hasHardwareCompass) {
      startCompassCapture();
    } else {
      setIsEditingManual(true);
    }
  };

  const handleUpdateClick = () => {
    if (warningReason === null) {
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
          permissionPending={permissionPending}
          allowManualOverride={allowManualOverride}
          onConfirm={(bearing, type) =>
            handleConfirmBearing(bearing, 'device-compass', type)
          }
          onCancel={() => setIsCapturing(false)}
          onEnterManually={() => {
            setIsCapturing(false);
            setIsManualOverride(true);
            setIsEditingManual(true);
          }}
          onSignal={() => setCompassCaptureFallback(null)}
          onFallbackToManual={fallBackToManual}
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

    // Case B/C, or the user chose manual override. `isEditingManual` keeps the
    // input open if another field restores the compass while the user is typing.
    if (
      isManualOverride ||
      isEditingManual ||
      (warningReason !== null && !isCleared)
    ) {
      return (
        <ManualBearingInput
          precision={precision}
          initialBearing={capturedBearing}
          disabled={disabled}
          showCancel={capturedBearing !== null || isManualOverride}
          warningReason={warningReason}
          onUseDeviceCompass={
            hasHardwareCompass ? startCompassCapture : undefined
          }
          onSubmit={bearing =>
            handleConfirmBearing(bearing, 'manual', 'unknown')
          }
          onClear={handleClearBearing}
          onCancel={() => {
            setIsEditingManual(false);
            setIsManualOverride(false);
          }}
        />
      );
    }

    // Case A initial state, or any case after Clear: 'Take bearing' button
    return (
      <Box sx={{mt: 1.5}}>
        <Button
          variant="contained"
          color="primary"
          disabled={disabled}
          onClick={handleTakeBearingClick}
          startIcon={<ExploreIcon />}
          sx={{
            width: {xs: '100%', md: '350px'},
            py: 1.25,
            px: 2.5,
            minHeight: '44px',
            fontWeight: 600,
            borderRadius: 2,
            boxShadow: 2,
            textTransform: 'none',
            whiteSpace: 'normal',
            wordWrap: 'break-word',
            '&:hover': {
              boxShadow: 4,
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
  const numeric = extractBearingNumber(props.value);
  const rawPrecision =
    props.renderContext?.uiSpecification?.fields?.[
      props.renderContext.fieldId
    ]?.['component-parameters']?.precision;
  const precision = resolveBearingPrecision(
    typeof rawPrecision === 'number' ? rawPrecision : undefined
  );
  const formatted = formatBearingViewValue(numeric, precision);
  if (formatted === null || numeric === null) {
    return <EmptyResponsePlaceholder />;
  }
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
 * Validate a compass bearing stored as a structured JSON object
 * `{value, source, type}`.
 * FormValidation wraps optional fields with `.nullable().optional()`.
 */
const valueSchema = (_props: TakeBearingFieldProps) => BearingValueSchema;

// ============================================================================
// Field Registration
// ============================================================================

export const takeBearingFieldSpec: FieldInfo<FieldProps> = {
  namespace: 'faims-custom',
  name: 'TakeBearing',
  returns: 'faims-core::JSON',
  component: TakeBearing,
  fieldPropsSchema: TakeBearingFieldPropsSchema,
  fieldDataSchemaFunction: valueSchema,
  templateFunction: bearingValueForTemplate,
  valueMapper: bearingValueMapper,
  conditionValueKind: 'ordered',
  view: {
    component: TakeBearingRenderer,
    config: {},
    attributes: {singleColumn: false},
  },
};
