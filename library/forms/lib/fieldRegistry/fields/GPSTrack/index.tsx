// SPDX-License-Identifier: Apache-2.0
import {logError} from '@faims3/data-model';
import DeleteIcon from '@mui/icons-material/Delete';
import GpsFixedIcon from '@mui/icons-material/GpsFixed';
import RouteIcon from '@mui/icons-material/Route';
import {
  Alert,
  Box,
  Button,
  Chip,
  Paper,
  Stack,
  Typography,
  useTheme,
} from '@mui/material';
import React, {useCallback, useMemo, useState} from 'react';
import {z} from 'zod';
import {
  RECORDING_TASK_OPTIONS,
  RecordingButtons,
  recordingControls,
  useBackgroundProcess,
} from '../../../backgroundTasks';
import {FailedTaskAlert} from '../../../backgroundTasks/components/FailedTaskAlert';
import {TaskAlertDialog} from '../../../backgroundTasks/components/TaskAlertDialog';
import {MapPreview} from '../../../components/maps/MapPreview';
import {LocationPermissionIssue} from '../../../components/PermissionAlerts';
import {
  FullFormConfig,
  FullFormManagerConfig,
} from '../../../formModule/formManagers/types';
import {MapRenderer} from '../../../rendering/fields/view/specialised/Mapping';
import {schemaWithAbsent} from '../../../validationModule/readableErrors';
import {FieldInfo} from '../../types';
import FieldWrapper from '../wrappers/FieldWrapper';
import {limitReachedAlert, limitWarningAlert} from './limitAlerts';
import {locationSource} from './locationSource';
import {
  buildGPSTrackGeoJSON,
  computeTrackDistanceMeters,
  sampleDistanceMeters,
  extractTrackSamples,
  formatDistance,
  formatTrackProgressLabel,
  limitWarningPoints,
  positionToTrackSample,
  shouldAcceptSample,
} from './trackUtils';
import {
  DEFAULT_GPS_MAX_POINTS,
  DEFAULT_GPS_MIN_DISTANCE_METERS,
  DEFAULT_GPS_REFRESH_RATE_SECONDS,
  DEFAULT_GPS_SAVE_INTERVAL_SECONDS,
  DEFAULT_GPS_TIMEOUT_MS,
  GPSTrackComponentProps,
  GPSTrackFeature,
  GPSTrackFieldProps,
  GPSTrackPropsSchema,
  GPSTrackSample,
  GPSTrackTaskMeta,
} from './types';

export {
  GPSTrackPropsSchema,
  type GPSTrackFeature,
  type GPSTrackFieldProps,
} from './types';

interface FullGPSTrackProps extends GPSTrackComponentProps {
  config: FullFormConfig;
}

/** Shares the row equally on phones without stretching on wide screens */
const TRACKING_BUTTON_SX = {
  flex: '1 1 0',
  maxWidth: 200,
  whiteSpace: 'nowrap',
} as const;

/**
 * Whether location access was refused. Also checks the message, because native
 * errors do not always have the browser's code.
 */
function isPermissionDeniedError(err: unknown): boolean {
  if (!err) return false;
  const code = (err as {code?: number}).code;
  if (code === 1) return true;
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes('permission') ||
    msg.includes('denied') ||
    msg.includes('not authorized')
  );
}

// ============================================================================
// Preview Mode
// ============================================================================

const GPSTrackPreview: React.FC<GPSTrackComponentProps> = props => {
  const {
    label,
    helperText,
    required,
    advancedHelperText,
    refreshRateSeconds = DEFAULT_GPS_REFRESH_RATE_SECONDS,
    saveIntervalSeconds = DEFAULT_GPS_SAVE_INTERVAL_SECONDS,
    minDistanceMeters = DEFAULT_GPS_MIN_DISTANCE_METERS,
  } = props;
  const theme = useTheme();

  return (
    <FieldWrapper
      heading={label}
      subheading={helperText}
      required={required}
      advancedHelperText={advancedHelperText}
      errors={props.state.meta.errors as unknown as string[]}
    >
      <Paper
        sx={{
          padding: theme.spacing(3),
          textAlign: 'center',
          bgcolor: theme.palette.grey[100],
          borderRadius: theme.spacing(2),
          marginTop: theme.spacing(1.5),
        }}
      >
        <RouteIcon sx={{fontSize: 40, color: 'text.secondary', mb: 1}} />
        <Typography variant="subtitle1" gutterBottom>
          GPS Track (Preview Mode)
        </Typography>
        <Typography variant="body2" color="text.secondary">
          Samples every {refreshRateSeconds}s · Auto-saves every{' '}
          {saveIntervalSeconds}s
          {minDistanceMeters > 0 ? ` · Min move ${minDistanceMeters}m` : ''}
        </Typography>
      </Paper>
    </FieldWrapper>
  );
};

// ============================================================================
// Full Mode
// ============================================================================

const GPSTrackFull: React.FC<FullGPSTrackProps> = props => {
  const {
    label,
    buttonLabelText,
    helperText,
    required,
    advancedHelperText,
    disabled = false,
    refreshRateSeconds = DEFAULT_GPS_REFRESH_RATE_SECONDS,
    saveIntervalSeconds = DEFAULT_GPS_SAVE_INTERVAL_SECONDS,
    enableHighAccuracy = true,
    minDistanceMeters = DEFAULT_GPS_MIN_DISTANCE_METERS,
    maxPoints: fieldMaxPoints = DEFAULT_GPS_MAX_POINTS,
    timeout = DEFAULT_GPS_TIMEOUT_MS,
    state,
    fieldId,
    setFieldData,
  } = props;

  const theme = useTheme();
  const managerConfig = props.config as FullFormManagerConfig;
  const {recordId, formId, formLabel, recordLabel} = managerConfig.taskContext;
  const appName = props.config.appName ?? 'FAIMS3';
  const maxPoints = Math.min(
    fieldMaxPoints,
    props.config.gpsTrackMaxPoints ?? Infinity
  );

  const [localError, setLocalError] = useState<string | null>(null);
  const [confirmingRemoval, setConfirmingRemoval] = useState(false);

  const {activeTask, failedTask, start, dispatchAction, retry, dismissFailed} =
    useBackgroundProcess<GPSTrackTaskMeta, GPSTrackFeature | null>({
      recordId,
      fieldId,
    });

  const isTracking = Boolean(activeTask);
  const isPaused = activeTask?.meta.isPaused ?? false;
  const isSaving =
    activeTask?.meta.isSaving === true || activeTask?.status === 'completing';

  // A failed final save leaves points that only the failed task still holds
  const hasUnsavedFailure = failedTask?.hasUnsavedData ?? false;

  const storedTrack = (state.value?.data ?? null) as GPSTrackFeature | null;
  const storedPointCount = storedTrack?.properties?.pointCount ?? 0;
  const storedDistance = storedTrack?.properties?.totalDistanceMeters ?? 0;
  const isFull = !isTracking && storedPointCount >= maxPoints;

  const displayPointCount = activeTask
    ? activeTask.meta.pointCount
    : storedPointCount;
  const displayDistance = activeTask
    ? activeTask.meta.totalDistanceMeters
    : storedDistance;
  const accuracy = activeTask?.meta.lastAccuracyMeters ?? null;
  const unsavedPoints = activeTask?.meta.unsavedPoints ?? 0;
  const lastSavedAt = activeTask?.meta.lastSavedAt ?? null;
  const stats = [
    {label: 'Points', value: String(displayPointCount)},
    {label: 'Distance', value: formatDistance(displayDistance)},
    ...(accuracy === null
      ? []
      : [{label: 'Accuracy', value: `±${Math.round(accuracy)} m`}]),
  ];

  const mapConfig = useMemo(() => props.config.mapConfig(), [props.config]);

  const startButtonLabel =
    buttonLabelText ??
    (storedPointCount > 0 ? 'Continue Track' : 'Start GPS Track');

  const handleStart = useCallback(() => {
    setLocalError(null);
    if (failedTask) {
      dismissFailed();
    }

    const existingSamples = extractTrackSamples(storedTrack);
    const existingStartedAt =
      storedTrack?.properties?.startedAt ?? new Date().toISOString();
    const initialDistance = computeTrackDistanceMeters(existingSamples);
    const lastExisting = existingSamples[existingSamples.length - 1];

    const safeRefreshMs = Math.max(1000, Math.round(refreshRateSeconds * 1000));
    const safeSaveMs = Math.max(5000, Math.round(saveIntervalSeconds * 1000));

    // Held outside `run` so a retry after a failed final save still has the
    // points that were not stored.
    const samples: GPSTrackSample[] = [...existingSamples];
    // Kept as a running total: adding up a long track on every sample is slow
    let totalDistance = initialDistance;
    let dirtyCount = 0;
    let finalSavePending = false;

    try {
      start({
        ...RECORDING_TASK_OPTIONS,
        recordId,
        formId,
        fieldId,
        label: label || 'GPS Track',
        formLabel,
        recordLabel,
        fieldLabel: label || fieldId,
        dedupeKey: `gps-track:${recordId}:${fieldId}`,
        controls: recordingControls(false),
        initialMeta: {
          isPaused: false,
          isSaving: false,
          pointCount: existingSamples.length,
          totalDistanceMeters: initialDistance,
          lastAccuracyMeters: lastExisting?.accuracy ?? null,
          lastSampleAt: lastExisting?.timestamp ?? null,
          lastSavedAt: storedTrack ? Date.now() : null,
          unsavedPoints: 0,
          permissionError: false,
        },
        run: async ctx => {
          const startedAt = existingStartedAt;
          const trackLabel = label || 'GPS Track';
          let paused = false;
          let finished = false;
          let limitWarned = false;
          let stoppedAtLimit = false;
          // Goes up on each pause, so a fix asked for before it can be dropped
          let samplingPeriod = 0;
          let samplingInFlight: number | null = null;
          // Kept apart so that a good fix does not hide a failed save
          let saveProblem: string | null = null;
          let locationProblem: string | null = null;
          const showProblems = () =>
            ctx.setDegraded(saveProblem ?? locationProblem);
          let inFlightSave: Promise<void> | null = null;
          let hasCommittedOnce = existingSamples.length > 0;
          let sampleTimer: ReturnType<typeof setInterval> | null = null;
          let saveTimer: ReturnType<typeof setInterval> | null = null;

          const clearTimers = () => {
            if (sampleTimer !== null) {
              clearInterval(sampleTimer);
              sampleTimer = null;
            }
            if (saveTimer !== null) {
              clearInterval(saveTimer);
              saveTimer = null;
            }
          };

          const publishTelemetry = (
            extra: Partial<GPSTrackTaskMeta> = {}
          ): GPSTrackTaskMeta => {
            const last = samples[samples.length - 1];
            let nextMeta!: GPSTrackTaskMeta;
            ctx.updateMeta(prev => {
              nextMeta = {
                ...prev,
                isPaused: paused,
                pointCount: samples.length,
                totalDistanceMeters: totalDistance,
                lastAccuracyMeters: last?.accuracy ?? prev.lastAccuracyMeters,
                lastSampleAt: last?.timestamp ?? prev.lastSampleAt,
                unsavedPoints: dirtyCount,
                ...extra,
              };
              return nextMeta;
            });
            ctx.reportProgress({
              mode: 'indeterminate',
              label: formatTrackProgressLabel(nextMeta),
            });
            return nextMeta;
          };

          const flushTrackToRecord = async (
            force = false,
            throwOnError = false
          ) => {
            if (inFlightSave) {
              if (!force) return;
              await inFlightSave;
            }
            if (samples.length === 0) return;
            if (!force && dirtyCount === 0) return;

            const runSave = async () => {
              const snapshotSamples = samples.map(s => ({...s}));
              const committedDirty = dirtyCount;
              ctx.updateMeta(prev => ({...prev, isSaving: true}));

              try {
                const feature = buildGPSTrackGeoJSON({
                  samples: snapshotSamples,
                  startedAt,
                  updatedAt: new Date().toISOString(),
                  refreshRateSeconds,
                  saveIntervalSeconds,
                  totalDistanceMeters: Math.round(totalDistance * 100) / 100,
                });
                if (feature) {
                  await ctx.field.updateData(() => feature, {
                    commit: 'immediate',
                  });
                  dirtyCount = Math.max(0, dirtyCount - committedDirty);
                  hasCommittedOnce = true;
                  saveProblem = null;
                  showProblems();
                  publishTelemetry({
                    isSaving: false,
                    lastSavedAt: Date.now(),
                  });
                } else {
                  ctx.updateMeta(prev => ({...prev, isSaving: false}));
                }
              } catch (err) {
                logError(err);
                ctx.updateMeta(prev => ({...prev, isSaving: false}));
                if (throwOnError) {
                  throw new Error(
                    'Could not save the GPS track. Retry to save the remaining points.'
                  );
                }
                saveProblem = 'Auto-save delayed; retrying on next interval.';
                showProblems();
              }
            };

            const p = runSave();
            inFlightSave = p;
            try {
              await p;
            } finally {
              if (inFlightSave === p) {
                inFlightSave = null;
              }
            }
          };

          const checkLimit = () => {
            if (finished) return;
            if (samples.length >= maxPoints) {
              stoppedAtLimit = true;
              void ctx.stop();
            } else if (
              !limitWarned &&
              samples.length >= limitWarningPoints(maxPoints)
            ) {
              limitWarned = true;
              void ctx.alert(
                limitWarningAlert({
                  label: trackLabel,
                  pointCount: samples.length,
                  maxPoints,
                  refreshRateSeconds,
                })
              );
            }
          };

          // The first fix after starting or resuming must be a new one: an older
          // fix could be from before the user reached the start of this track.
          const sampleOnce = async (
            isInitial: boolean,
            needsNewFix = false
          ) => {
            const period = samplingPeriod;
            if (finished || paused || samplingInFlight === period) return;
            samplingInFlight = period;
            try {
              const position = await locationSource.getPosition({
                enableHighAccuracy,
                timeout,
                maxAgeMs: needsNewFix ? 0 : safeRefreshMs / 2,
              });
              // Stopped, cancelled or paused while waiting for this fix
              if (finished || period !== samplingPeriod) return;
              const sample = positionToTrackSample(position);
              const prev = samples[samples.length - 1];
              if (shouldAcceptSample(prev, sample, minDistanceMeters)) {
                if (prev) totalDistance += sampleDistanceMeters(prev, sample);
                samples.push(sample);
                dirtyCount += 1;
              }
              locationProblem = null;
              showProblems();
              publishTelemetry({permissionError: false});

              // Commit immediately on the very first point so teammates and
              // OverviewMap see the track begin without waiting for the save interval.
              if (!hasCommittedOnce && samples.length > 0) {
                await flushTrackToRecord(true);
              }
              checkLimit();
            } catch (err) {
              if (finished) return;
              logError(err);
              const permDenied = isPermissionDeniedError(err);
              if (isInitial && permDenied) {
                publishTelemetry({permissionError: true});
                throw new Error('Location permission denied.');
              }
              if (period !== samplingPeriod) return;
              publishTelemetry({permissionError: permDenied});
              locationProblem = permDenied
                ? 'Location permission denied.'
                : 'Waiting for GPS signal…';
              showProblems();
            } finally {
              if (samplingInFlight === period) samplingInFlight = null;
            }
          };

          // Retrying a failed final save: store what is left, don't record more
          if (finalSavePending) {
            ctx.setControls([]);
            await flushTrackToRecord(true, true);
            finalSavePending = false;
            return;
          }

          const startTimers = () => {
            sampleTimer = setInterval(() => {
              void sampleOnce(false);
            }, safeRefreshMs);

            saveTimer = setInterval(() => {
              // Also while paused, in case the save made on pausing failed
              if (dirtyCount > 0) {
                void flushTrackToRecord(false);
              }
            }, safeSaveMs);
          };

          await new Promise<void>((resolve, reject) => {
            const finalizeStop = async () => {
              if (finished) return;
              finished = true;
              clearTimers();
              ctx.setControls([]);
              ctx.reportProgress({
                mode: 'indeterminate',
                label: 'Saving GPS track…',
              });
              try {
                if (samples.length > 0 && dirtyCount > 0) {
                  await flushTrackToRecord(true, true);
                }
                if (stoppedAtLimit) {
                  void ctx.alert(
                    limitReachedAlert({
                      label: trackLabel,
                      maxPoints,
                      saved: true,
                    })
                  );
                }
                resolve();
              } catch (err) {
                finalSavePending = true;
                ctx.setHasUnsavedData(true);
                if (stoppedAtLimit) {
                  void ctx.alert(
                    limitReachedAlert({
                      label: trackLabel,
                      maxPoints,
                      saved: false,
                    })
                  );
                }
                publishTelemetry();
                reject(
                  err instanceof Error
                    ? err
                    : new Error('Failed to save GPS track.')
                );
              }
            };

            const finalizeCancel = () => {
              if (finished) return;
              finished = true;
              clearTimers();
              resolve();
            };

            const unsubBg = ctx.onAppEvent('app:background', () => {
              if (!finished && dirtyCount > 0) {
                void flushTrackToRecord(false);
              }
            });

            const unsubAction = ctx.onAction(async actionId => {
              if (finished) return;
              if (actionId === 'pause' && !paused) {
                paused = true;
                samplingPeriod += 1;
                ctx.setStatus('paused');
                ctx.setControls(recordingControls(true));
                publishTelemetry();
                if (dirtyCount > 0) {
                  await flushTrackToRecord(false);
                }
              } else if (actionId === 'resume' && paused) {
                paused = false;
                locationProblem = null;
                ctx.setStatus('running');
                showProblems();
                ctx.setControls(recordingControls(false));
                publishTelemetry();
                void sampleOnce(false, true);
              } else if (actionId === 'save-now') {
                await flushTrackToRecord(true);
              } else if (actionId === 'stop') {
                unsubAction();
                unsubBg();
                await finalizeStop();
              } else if (actionId === 'cancel') {
                unsubAction();
                unsubBg();
                finalizeCancel();
              }
            });

            ctx.signal.addEventListener(
              'abort',
              () => {
                unsubAction();
                unsubBg();
                finalizeCancel();
              },
              {once: true}
            );

            // Capture the first point immediately so permission issues surface
            // fast. The handlers above are already in place, because a fix can
            // take a while and the user may stop before it arrives.
            sampleOnce(true, true).then(
              () => {
                if (!finished) startTimers();
              },
              err => {
                if (finished) return;
                finished = true;
                unsubAction();
                unsubBg();
                reject(err);
              }
            );
          });
        },
      });
    } catch (e) {
      logError(e);
      setLocalError(
        e instanceof Error ? e.message : 'Failed to start GPS tracking.'
      );
    }
  }, [
    failedTask,
    dismissFailed,
    storedTrack,
    refreshRateSeconds,
    saveIntervalSeconds,
    start,
    recordId,
    formId,
    fieldId,
    label,
    formLabel,
    recordLabel,
    enableHighAccuracy,
    timeout,
    minDistanceMeters,
    maxPoints,
  ]);

  const handleSaveNow = useCallback(() => {
    void dispatchAction('save-now');
  }, [dispatchAction]);

  const handleRetry = useCallback(() => {
    retry().catch(e => {
      logError(e);
      setLocalError(e instanceof Error ? e.message : 'Failed to retry.');
    });
  }, [retry]);

  const handleRemove = useCallback(() => {
    if (isTracking) return;
    // Otherwise a retry could bring the removed track back
    dismissFailed();
    setFieldData(null);
    setLocalError(null);
  }, [isTracking, dismissFailed, setFieldData]);

  const showPermissionAlert =
    activeTask?.meta.permissionError === true ||
    failedTask?.meta.permissionError === true;

  // FailedTaskAlert already says what went wrong, when it is showing
  const displayedError =
    localError ?? (showPermissionAlert ? failedTask?.error : null);
  let relevantErrors = state.meta.errors as unknown as string[];
  if (displayedError) {
    relevantErrors = [...relevantErrors, displayedError];
  }

  return (
    <FieldWrapper
      heading={label}
      subheading={
        helperText ??
        `Records GPS points every ${refreshRateSeconds}s and syncs every ${saveIntervalSeconds}s`
      }
      required={required}
      advancedHelperText={advancedHelperText}
      errors={relevantErrors}
    >
      <Box sx={{width: '100%', mt: 1}}>
        {failedTask && !showPermissionAlert && (
          <FailedTaskAlert
            task={failedTask}
            fallbackMessage="GPS track recording failed."
            onRetry={handleRetry}
            onDismiss={dismissFailed}
          />
        )}

        {activeTask?.degradedReason && (
          <Alert severity="warning" sx={{mb: 1.5}}>
            {activeTask.degradedReason}
          </Alert>
        )}

        <Stack
          direction="row"
          sx={{alignItems: 'center', flexWrap: 'wrap', gap: 1}}
        >
          {!isTracking && !isFull && (
            <Button
              variant="contained"
              color="primary"
              startIcon={<GpsFixedIcon />}
              disabled={disabled || hasUnsavedFailure}
              onClick={handleStart}
            >
              {startButtonLabel}
            </Button>
          )}

          {isTracking && (
            <RecordingButtons
              isPaused={isPaused}
              isSaving={isSaving}
              stopLabel="Stop & Save"
              onAction={dispatchAction}
              buttonSx={TRACKING_BUTTON_SX}
            />
          )}

          {!isTracking && storedPointCount > 0 && !disabled && (
            <Button
              variant="text"
              color="error"
              startIcon={<DeleteIcon />}
              onClick={() => setConfirmingRemoval(true)}
            >
              Remove Track
            </Button>
          )}
        </Stack>

        {isFull && (
          <Alert severity="info" sx={{mt: 1.5}}>
            This track has reached its limit of {maxPoints.toLocaleString()}{' '}
            points. To record another one here, remove it first.
          </Alert>
        )}

        {confirmingRemoval && !isTracking && (
          <TaskAlertDialog
            severity="warning"
            title="Remove this GPS track?"
            message={
              <>
                This deletes all {storedPointCount.toLocaleString()} points (
                {formatDistance(storedDistance)}) from “{label || 'GPS Track'}”
                {hasUnsavedFailure && ', including points not saved yet'}.{' '}
                <strong>You can’t undo this.</strong>
              </>
            }
            dismissible
            actions={[
              {id: 'keep', label: 'Keep track'},
              {
                id: 'remove',
                label: 'Remove track',
                color: 'error',
                variant: 'contained',
              },
            ]}
            onAction={actionId => {
              setConfirmingRemoval(false);
              if (actionId === 'remove') handleRemove();
            }}
            onDismiss={() => setConfirmingRemoval(false)}
          />
        )}

        {isTracking && (
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{display: 'block', mt: 1}}
          >
            You can keep working in other sections while this records.
          </Typography>
        )}

        {showPermissionAlert && (
          <Box sx={{mt: 1.5}}>
            <LocationPermissionIssue appName={appName} />
          </Box>
        )}

        {(isTracking || displayPointCount > 0) && (
          <Paper
            variant="outlined"
            sx={{p: 1.5, mt: 1.5, backgroundColor: theme.palette.grey[50]}}
          >
            {isTracking && (
              <Chip
                size="small"
                color={isPaused ? 'default' : 'error'}
                label={isPaused ? 'Paused' : 'Recording'}
                sx={{mb: 1}}
              />
            )}

            <Box
              component="dl"
              sx={{
                display: 'grid',
                gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                columnGap: 1,
                m: 0,
              }}
            >
              {stats.map(({label: statLabel, value}) => (
                // Reversed so the value reads first but the label comes first
                // in the markup, as a description list needs
                <Box
                  key={statLabel}
                  sx={{display: 'flex', flexDirection: 'column-reverse'}}
                >
                  <Typography
                    component="dt"
                    variant="caption"
                    color="text.secondary"
                  >
                    {statLabel}
                  </Typography>
                  <Typography
                    component="dd"
                    variant="body1"
                    sx={{
                      m: 0,
                      fontWeight: 600,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {value}
                  </Typography>
                </Box>
              ))}
            </Box>

            {isTracking && (
              <Stack
                direction="row"
                sx={{
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  columnGap: 1,
                  mt: 1,
                  pt: 0.5,
                  borderTop: 1,
                  borderColor: 'divider',
                }}
              >
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{minWidth: 0, fontVariantNumeric: 'tabular-nums'}}
                >
                  {lastSavedAt
                    ? `Saved ${new Date(lastSavedAt).toLocaleTimeString()}`
                    : 'Not saved yet'}
                  {unsavedPoints > 0 ? ` · ${unsavedPoints} to save` : ''}
                </Typography>
                <Button
                  size="small"
                  disabled={isSaving || displayPointCount === 0}
                  onClick={handleSaveNow}
                  sx={{flexShrink: 0, whiteSpace: 'nowrap'}}
                >
                  Save now
                </Button>
              </Stack>
            )}
          </Paper>
        )}

        {storedTrack && (
          <Box sx={{mt: 2}}>
            <MapPreview value={storedTrack} config={mapConfig} />
          </Box>
        )}
      </Box>
    </FieldWrapper>
  );
};

// ============================================================================
// Main Export & Field Spec
// ============================================================================

/** GPSTrack field component — routes to preview or full mode. */
export const GPSTrack: React.FC<GPSTrackComponentProps> = props => {
  if (props.config.mode === 'preview') {
    return <GPSTrackPreview {...props} />;
  } else if (props.config.mode === 'full') {
    return <GPSTrackFull {...props} config={props.config as FullFormConfig} />;
  }
  return null;
};

/**
 * Checks a stored track without visiting its points. The form validates every
 * field on each keystroke, and a track can hold tens of thousands of points.
 */
const StoredTrackSchema = z.custom<GPSTrackFeature>(value => {
  const track = value as Partial<GPSTrackFeature> | null | undefined;
  return (
    track?.type === 'Feature' &&
    (track.geometry?.type === 'Point' ||
      track.geometry?.type === 'LineString') &&
    Array.isArray(track.geometry.coordinates) &&
    Array.isArray(track.properties?.points) &&
    track.properties.points.length > 0
  );
});

/** Accepts no track, unless the field is required. */
const valueSchema = (props: GPSTrackFieldProps) => {
  const schema = schemaWithAbsent(
    null,
    z.union([StoredTrackSchema, z.null()], {
      error: 'A GPS track is required',
    })
  );
  if (props.required) {
    return schema.refine(val => val !== null, {
      message: 'A GPS track is required',
    });
  }
  return schema;
};

/** Field specification for registering the GPSTrack component. */
export const gpsTrackFieldSpec: FieldInfo<GPSTrackComponentProps> = {
  namespace: 'faims-custom',
  name: 'GPSTrack',
  returns: 'faims-core::JSON',
  component: GPSTrack,
  fieldPropsSchema: GPSTrackPropsSchema,
  fieldDataSchemaFunction: valueSchema,
  view: {component: MapRenderer, config: {}},
};
