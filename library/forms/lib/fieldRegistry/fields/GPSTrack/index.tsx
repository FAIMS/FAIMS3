// SPDX-License-Identifier: Apache-2.0
import {Geolocation} from '@capacitor/geolocation';
import {logError} from '@faims3/data-model';
import DeleteIcon from '@mui/icons-material/Delete';
import GpsFixedIcon from '@mui/icons-material/GpsFixed';
import PauseIcon from '@mui/icons-material/Pause';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import RouteIcon from '@mui/icons-material/Route';
import SaveIcon from '@mui/icons-material/Save';
import StopIcon from '@mui/icons-material/Stop';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Paper,
  Stack,
  Typography,
  useTheme,
} from '@mui/material';
import React, {useCallback, useMemo, useState} from 'react';
import {z} from 'zod';
import {
  TaskControlAction,
  useBackgroundProcess,
} from '../../../backgroundTasks';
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
import {
  buildGPSTrackGeoJSON,
  computeTrackDistanceMeters,
  extractTrackSamples,
  formatDistance,
  formatTrackProgressLabel,
  positionToTrackSample,
  shouldAcceptSample,
} from './trackUtils';
import {
  DEFAULT_GPS_MIN_DISTANCE_METERS,
  DEFAULT_GPS_REFRESH_RATE_SECONDS,
  DEFAULT_GPS_SAVE_INTERVAL_SECONDS,
  DEFAULT_GPS_TIMEOUT_MS,
  GPSTrackComponentProps,
  GPSTrackFeature,
  GPSTrackFeatureSchema,
  GPSTrackFieldProps,
  GPSTrackPropsSchema,
  GPSTrackSample,
  GPSTrackTaskMeta,
} from './types';

export {
  DEFAULT_GPS_MIN_DISTANCE_METERS,
  DEFAULT_GPS_REFRESH_RATE_SECONDS,
  DEFAULT_GPS_SAVE_INTERVAL_SECONDS,
  DEFAULT_GPS_TIMEOUT_MS,
  GPSTrackFeatureSchema,
  GPSTrackPropsSchema,
  type GPSTrackComponentProps,
  type GPSTrackFeature,
  type GPSTrackFieldProps,
  type GPSTrackSample,
  type GPSTrackTaskMeta,
} from './types';

export const GPS_TRACK_EXCLUSIVE_KEY = 'gps-track';

interface FullGPSTrackProps extends GPSTrackComponentProps {
  config: FullFormConfig;
}

function trackControls(isPaused: boolean): TaskControlAction[] {
  return [
    isPaused
      ? {id: 'resume', label: 'Resume', icon: 'resume', color: 'primary'}
      : {id: 'pause', label: 'Pause', icon: 'pause', color: 'inherit'},
    {id: 'stop', label: 'Stop & Save', icon: 'stop', color: 'error'},
  ];
}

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
    timeout = DEFAULT_GPS_TIMEOUT_MS,
    state,
    fieldId,
    setFieldData,
  } = props;

  const theme = useTheme();
  const managerConfig = props.config as FullFormManagerConfig;
  const recordId = managerConfig.taskContext?.recordId ?? props.config.recordId;
  const formId = managerConfig.taskContext?.formId ?? '';
  const recordLabel = managerConfig.taskContext?.recordLabel;
  const appName = props.config.appName ?? 'FAIMS3';

  const [localError, setLocalError] = useState<string | null>(null);

  const {
    activeTask,
    failedTask,
    lockOwner,
    isLockedByOther,
    start,
    dispatchAction,
    stop,
    retry,
    dismissFailed,
  } = useBackgroundProcess<GPSTrackTaskMeta, GPSTrackFeature | null>({
    recordId,
    fieldId,
    exclusiveKey: GPS_TRACK_EXCLUSIVE_KEY,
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

  const displayPointCount = activeTask
    ? activeTask.meta.pointCount
    : storedPointCount;
  const displayDistance = activeTask
    ? activeTask.meta.totalDistanceMeters
    : storedDistance;
  const latestCoordinate = useMemo<[number, number] | null>(() => {
    if (activeTask?.meta.latestCoordinate) {
      return activeTask.meta.latestCoordinate;
    }
    const pts = storedTrack?.properties?.points;
    if (pts && pts.length > 0) {
      const last = pts[pts.length - 1];
      return [last.longitude, last.latitude];
    }
    return null;
  }, [activeTask?.meta.latestCoordinate, storedTrack]);

  const mapConfig = useMemo(() => props.config.mapConfig(), [props.config]);

  const startButtonLabel =
    buttonLabelText ??
    (storedPointCount > 0 ? 'Continue Track' : 'Start GPS Track');

  const handleStart = useCallback(() => {
    setLocalError(null);
    if (failedTask) {
      dismissFailed();
    }
    if (isLockedByOther) {
      setLocalError('Another GPS track field is currently recording.');
      return;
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
    let dirtyCount = 0;
    let finalSavePending = false;

    try {
      start({
        recordId,
        formId,
        fieldId,
        label: label || 'GPS Track',
        recordLabel,
        fieldLabel: label || fieldId,
        kind: 'continuous',
        scope: 'lineage',
        onLeaveScope: 'confirm',
        allowPromoteToNotebook: true,
        dedupeKey: `gps-track:${recordId}:${fieldId}`,
        exclusiveKey: GPS_TRACK_EXCLUSIVE_KEY,
        conflictPolicy: 'reject',
        trayVisibility: 'always',
        controls: trackControls(false),
        initialMeta: {
          isPaused: false,
          isSaving: false,
          pointCount: existingSamples.length,
          totalDistanceMeters: initialDistance,
          lastAccuracyMeters: lastExisting?.accuracy ?? null,
          lastSampleAt: lastExisting?.timestamp ?? null,
          lastSavedAt: storedTrack ? Date.now() : null,
          unsavedPoints: 0,
          latestCoordinate: lastExisting
            ? [lastExisting.longitude, lastExisting.latitude]
            : null,
          permissionError: false,
        },
        run: async ctx => {
          const startedAt = existingStartedAt;
          let paused = false;
          let finished = false;
          let samplingInFlight = false;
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
            const distance = computeTrackDistanceMeters(samples);
            let nextMeta!: GPSTrackTaskMeta;
            ctx.updateMeta(prev => {
              nextMeta = {
                ...prev,
                isPaused: paused,
                pointCount: samples.length,
                totalDistanceMeters: distance,
                lastAccuracyMeters: last?.accuracy ?? prev.lastAccuracyMeters,
                lastSampleAt: last?.timestamp ?? prev.lastSampleAt,
                unsavedPoints: dirtyCount,
                latestCoordinate: last
                  ? [last.longitude, last.latitude]
                  : prev.latestCoordinate,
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
                });
                if (feature) {
                  await ctx.field.updateData(() => feature, {
                    commit: 'immediate',
                  });
                  dirtyCount = Math.max(0, dirtyCount - committedDirty);
                  hasCommittedOnce = true;
                  ctx.setDegraded(null);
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
                ctx.setDegraded(
                  'Auto-save delayed; retrying on next interval.'
                );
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

          const sampleOnce = async (isInitial: boolean) => {
            if (finished || paused || samplingInFlight) return;
            samplingInFlight = true;
            try {
              const position = await Geolocation.getCurrentPosition({
                enableHighAccuracy,
                timeout,
                maximumAge: 0,
              });
              // Stopped or cancelled while waiting for this fix
              if (finished) return;
              const sample = positionToTrackSample(position);
              const prev = samples[samples.length - 1];
              if (shouldAcceptSample(prev, sample, minDistanceMeters)) {
                samples.push(sample);
                dirtyCount += 1;
              }
              ctx.setDegraded(null);
              publishTelemetry({permissionError: false});

              // Commit immediately on the very first point so teammates and
              // OverviewMap see the track begin without waiting for the save interval.
              if (!hasCommittedOnce && samples.length > 0) {
                await flushTrackToRecord(true);
              }
            } catch (err) {
              if (finished) return;
              logError(err);
              const permDenied = isPermissionDeniedError(err);
              if (isInitial && permDenied) {
                publishTelemetry({permissionError: true});
                throw new Error('Location permission denied.');
              }
              publishTelemetry({permissionError: permDenied});
              ctx.setDegraded(
                permDenied
                  ? 'Location permission denied.'
                  : 'Waiting for GPS signal…'
              );
            } finally {
              samplingInFlight = false;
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
              if (!paused && dirtyCount > 0) {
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
                resolve();
              } catch (err) {
                finalSavePending = true;
                ctx.setHasUnsavedData(true);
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
                ctx.setStatus('paused');
                ctx.setControls(trackControls(true));
                publishTelemetry();
                if (dirtyCount > 0) {
                  await flushTrackToRecord(false);
                }
              } else if (actionId === 'resume' && paused) {
                paused = false;
                ctx.setDegraded(null);
                ctx.setStatus('running');
                ctx.setControls(trackControls(false));
                publishTelemetry();
                void sampleOnce(false);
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
            sampleOnce(true).then(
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
    isLockedByOther,
    storedTrack,
    refreshRateSeconds,
    saveIntervalSeconds,
    start,
    recordId,
    formId,
    fieldId,
    label,
    recordLabel,
    enableHighAccuracy,
    timeout,
    minDistanceMeters,
  ]);

  const handlePause = useCallback(() => {
    void dispatchAction('pause');
  }, [dispatchAction]);

  const handleResume = useCallback(() => {
    void dispatchAction('resume');
  }, [dispatchAction]);

  const handleSaveNow = useCallback(() => {
    void dispatchAction('save-now');
  }, [dispatchAction]);

  const handleStop = useCallback(() => {
    void stop();
  }, [stop]);

  const handleRetry = useCallback(() => {
    retry().catch(e => {
      logError(e);
      setLocalError(e instanceof Error ? e.message : 'Failed to retry.');
    });
  }, [retry]);

  const handleClear = useCallback(() => {
    if (isTracking) return;
    setFieldData(null);
    setLocalError(null);
  }, [isTracking, setFieldData]);

  const showPermissionAlert =
    activeTask?.meta.permissionError === true ||
    failedTask?.meta.permissionError === true;

  const displayedError = localError ?? failedTask?.error ?? null;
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
          <Alert
            severity="error"
            sx={{mb: 1.5}}
            action={
              <>
                <Button color="inherit" size="small" onClick={handleRetry}>
                  Retry
                </Button>
                <Button color="inherit" size="small" onClick={dismissFailed}>
                  {hasUnsavedFailure ? 'Discard' : 'Dismiss'}
                </Button>
              </>
            }
          >
            {failedTask.error ?? 'GPS track recording failed.'}
          </Alert>
        )}

        {activeTask?.degradedReason && (
          <Alert severity="warning" sx={{mb: 1.5}}>
            {activeTask.degradedReason}
          </Alert>
        )}

        <Stack
          direction="row"
          spacing={1}
          sx={{alignItems: 'center', flexWrap: 'wrap', rowGap: 1}}
        >
          {!isTracking && (
            <Button
              variant="contained"
              color="primary"
              startIcon={<GpsFixedIcon />}
              disabled={disabled || isLockedByOther || hasUnsavedFailure}
              onClick={handleStart}
            >
              {startButtonLabel}
            </Button>
          )}

          {isTracking && !isPaused && (
            <Button
              variant="outlined"
              startIcon={<PauseIcon />}
              disabled={isSaving}
              onClick={handlePause}
            >
              Pause
            </Button>
          )}

          {isTracking && isPaused && (
            <Button
              variant="outlined"
              startIcon={<PlayArrowIcon />}
              disabled={isSaving}
              onClick={handleResume}
            >
              Resume
            </Button>
          )}

          {isTracking && (
            <>
              <Button
                variant="outlined"
                startIcon={
                  isSaving ? (
                    <CircularProgress size={16} color="inherit" />
                  ) : (
                    <SaveIcon />
                  )
                }
                disabled={isSaving || displayPointCount === 0}
                onClick={handleSaveNow}
              >
                Save Now
              </Button>
              <Button
                variant="contained"
                color="error"
                startIcon={
                  isSaving ? (
                    <CircularProgress size={16} color="inherit" />
                  ) : (
                    <StopIcon />
                  )
                }
                disabled={isSaving}
                onClick={handleStop}
              >
                {isSaving ? 'Saving…' : 'Stop & Save'}
              </Button>
            </>
          )}

          {!isTracking && storedPointCount > 0 && !disabled && (
            <Button
              variant="text"
              color="error"
              startIcon={<DeleteIcon />}
              onClick={handleClear}
            >
              Clear Track
            </Button>
          )}
        </Stack>

        {isTracking && (
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{display: 'block', mt: 1}}
          >
            Tracking continues in the background across sections and child
            forms, auto-saving every {saveIntervalSeconds}s.
          </Typography>
        )}

        {isLockedByOther && !isTracking && (
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{display: 'block', mt: 1}}
          >
            {lockOwner?.label
              ? `"${lockOwner.label}" is currently recording a GPS track.`
              : 'Another GPS track field is currently recording.'}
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
            sx={{
              p: 2,
              mt: 2,
              backgroundColor: theme.palette.grey[50],
            }}
          >
            <Stack
              direction="row"
              spacing={1}
              sx={{
                mb: 1,
                flexWrap: 'wrap',
                rowGap: 0.5,
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <Typography variant="subtitle2">Track Telemetry</Typography>
              <Stack direction="row" spacing={0.75} sx={{alignItems: 'center'}}>
                {isTracking && (
                  <Chip
                    size="small"
                    color={isPaused ? 'default' : 'error'}
                    label={isPaused ? 'Paused' : 'Recording'}
                  />
                )}
                <Chip
                  size="small"
                  variant="outlined"
                  label={`${refreshRateSeconds}s sample / ${saveIntervalSeconds}s save`}
                />
              </Stack>
            </Stack>

            <Box
              sx={{
                display: 'grid',
                gridTemplateColumns: 'auto 1fr',
                gap: 0.5,
                columnGap: 2,
                '& > dt': {fontWeight: 500, color: 'text.secondary'},
                '& > dd': {margin: 0},
              }}
              component="dl"
            >
              <dt>Points:</dt>
              <dd>
                {displayPointCount}
                {activeTask && activeTask.meta.unsavedPoints > 0
                  ? ` (${activeTask.meta.unsavedPoints} pending save)`
                  : ''}
              </dd>
              <dt>Distance:</dt>
              <dd>{formatDistance(displayDistance)}</dd>
              {latestCoordinate && (
                <>
                  <dt>Latest Lat / Lon:</dt>
                  <dd>
                    {latestCoordinate[1].toFixed(6)},{' '}
                    {latestCoordinate[0].toFixed(6)}
                  </dd>
                </>
              )}
              {activeTask?.meta.lastAccuracyMeters !== null &&
                activeTask?.meta.lastAccuracyMeters !== undefined && (
                  <>
                    <dt>Accuracy:</dt>
                    <dd>{activeTask.meta.lastAccuracyMeters.toFixed(1)} m</dd>
                  </>
                )}
              {activeTask?.meta.lastSavedAt && (
                <>
                  <dt>Last Synced Save:</dt>
                  <dd>
                    {new Date(activeTask.meta.lastSavedAt).toLocaleTimeString()}
                  </dd>
                </>
              )}
            </Box>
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

export const GPSTrack: React.FC<GPSTrackComponentProps> = props => {
  if (props.config.mode === 'preview') {
    return <GPSTrackPreview {...props} />;
  } else if (props.config.mode === 'full') {
    return <GPSTrackFull {...props} config={props.config as FullFormConfig} />;
  }
  return null;
};

const valueSchema = (props: GPSTrackFieldProps) => {
  const schema = schemaWithAbsent(
    null,
    z.union([GPSTrackFeatureSchema, z.null()], {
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

export const gpsTrackFieldSpec: FieldInfo<GPSTrackComponentProps> = {
  namespace: 'faims-custom',
  name: 'GPSTrack',
  returns: 'faims-core::JSON',
  component: GPSTrack,
  fieldPropsSchema: GPSTrackPropsSchema,
  fieldDataSchemaFunction: valueSchema,
  view: {component: MapRenderer, config: {}},
};
