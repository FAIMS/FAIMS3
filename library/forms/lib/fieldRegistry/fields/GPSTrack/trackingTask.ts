// SPDX-License-Identifier: Apache-2.0
/** @file The background task that records a GPS track. */
import type {Position} from '@capacitor/geolocation';
import {logError} from '@faims3/data-model';
import {recordingControls, TaskRunContext} from '../../../backgroundTasks';
import {limitReachedAlert, limitWarningAlert} from './limitAlerts';
import {isPermissionDeniedError, locationSource} from './locationSource';
import {
  buildGPSTrackGeoJSON,
  computeTrackDistanceMeters,
  extractTrackSamples,
  formatTrackProgressLabel,
  limitWarningPoints,
  positionToTrackSample,
  sampleDistanceMeters,
  shouldAcceptSample,
} from './trackUtils';
import {
  GPSTrackFeature,
  GPSTrackTaskMeta,
  MIN_GPS_REFRESH_RATE_SECONDS,
  MIN_GPS_SAVE_INTERVAL_SECONDS,
} from './types';

type TrackTaskContext = TaskRunContext<
  GPSTrackTaskMeta,
  GPSTrackFeature | null
>;

/** The field's settings, and the track that it already holds. */
export interface GPSTrackTaskOptions {
  label: string;
  /** Carried on from, if there is one */
  storedTrack: GPSTrackFeature | null;
  refreshRateSeconds: number;
  saveIntervalSeconds: number;
  minDistanceMeters: number;
  maxPoints: number;
  enableHighAccuracy: boolean;
  timeoutMs: number;
}

const FINAL_SAVE_FAILED =
  'Could not save the GPS track. Retry to save the remaining points.';

/**
 * Makes the `run` function for one recording, and what it publishes to begin
 * with. It keeps the points until they are stored, so running it again after its
 * final save failed saves the rest rather than recording more.
 */
export function createGPSTrackTask({
  label,
  storedTrack,
  refreshRateSeconds,
  saveIntervalSeconds,
  minDistanceMeters,
  maxPoints,
  enableHighAccuracy,
  timeoutMs,
}: GPSTrackTaskOptions): {
  initialMeta: GPSTrackTaskMeta;
  run: (ctx: TrackTaskContext) => Promise<void>;
} {
  const startedAt =
    storedTrack?.properties?.startedAt ?? new Date().toISOString();
  const samples = extractTrackSamples(storedTrack);
  /** How many of `samples`, from the first, are stored */
  let savedCount = samples.length;
  // Kept as a running total: adding up a long track on every sample is slow
  let totalDistance = computeTrackDistanceMeters(samples);
  /** The user or the limit has ended the recording, so only saving is left */
  let hasStopped = false;

  const lastStored = samples.at(-1);
  const initialMeta: GPSTrackTaskMeta = {
    isPaused: false,
    isSaving: false,
    pointCount: samples.length,
    totalDistanceMeters: totalDistance,
    lastAccuracyMeters: lastStored?.accuracy ?? null,
    lastSampleAt: lastStored?.timestamp ?? null,
    lastSavedAt: storedTrack ? Date.now() : null,
    unsavedPoints: 0,
    permissionError: false,
  };

  let meta = initialMeta;
  const updateMeta = (
    ctx: TrackTaskContext,
    changes: Partial<GPSTrackTaskMeta>
  ) => {
    meta = {...meta, ...changes};
    ctx.updateMeta(() => meta);
  };

  /** Brings the field, bar and drawer up to date with the track. */
  const publish = (
    ctx: TrackTaskContext,
    changes: Partial<GPSTrackTaskMeta> = {}
  ) => {
    const last = samples.at(-1);
    updateMeta(ctx, {
      pointCount: samples.length,
      totalDistanceMeters: totalDistance,
      lastAccuracyMeters: last?.accuracy ?? null,
      lastSampleAt: last?.timestamp ?? null,
      unsavedPoints: samples.length - savedCount,
      ...changes,
    });
    ctx.reportProgress(formatTrackProgressLabel(meta));
  };

  const storeTrack = async (ctx: TrackTaskContext) => {
    // Points can be added while this is saving
    const count = samples.length;
    const feature = buildGPSTrackGeoJSON({
      samples,
      startedAt,
      updatedAt: new Date().toISOString(),
      refreshRateSeconds,
      saveIntervalSeconds,
      totalDistanceMeters: Math.round(totalDistance * 100) / 100,
    });
    updateMeta(ctx, {isSaving: true});
    try {
      await ctx.field.updateData(() => feature, {commit: 'immediate'});
    } catch (err) {
      logError(err);
      updateMeta(ctx, {isSaving: false});
      throw err;
    }
    savedCount = count;
    publish(ctx, {isSaving: false, lastSavedAt: Date.now()});
  };

  let saving: Promise<void> | null = null;

  /** Saves every point so far, after any save already under way. */
  const saveTrack = async (ctx: TrackTaskContext) => {
    while (saving) await saving.catch(() => undefined);
    if (savedCount === samples.length) return;
    saving = storeTrack(ctx).finally(() => {
      saving = null;
    });
    await saving;
  };

  /** Records until stopped or discarded, then saves what is left. */
  const record = (ctx: TrackTaskContext) =>
    new Promise<void>((resolve, reject) => {
      let isPaused = false;
      let hasEnded = false;
      let hasHadFix = false;
      let isLimitWarned = false;
      let isLimitReached = false;
      let stopSampling = () => {};

      // Kept apart so that a good fix does not hide a failed save
      let saveProblem: string | null = null;
      let locationProblem: string | null = null;
      const showProblem = () => ctx.setProblem(saveProblem ?? locationProblem);

      const autoSave = async () => {
        if (saving) return;
        try {
          await saveTrack(ctx);
          saveProblem = null;
        } catch {
          saveProblem = 'Auto-save delayed; retrying on next interval.';
        }
        if (!hasEnded) showProblem();
      };

      /** Ends everything that could still add to the track. */
      const end = () => {
        hasEnded = true;
        clearInterval(saveTimer);
        stopSampling();
        unsubscribes.forEach(unsubscribe => unsubscribe());
      };

      const checkLimit = () => {
        if (hasEnded) return;
        if (samples.length >= maxPoints) {
          isLimitReached = true;
          void ctx.stop();
        } else if (
          !isLimitWarned &&
          samples.length >= limitWarningPoints(maxPoints)
        ) {
          isLimitWarned = true;
          ctx.alert(
            limitWarningAlert({
              label,
              pointCount: samples.length,
              maxPoints,
              refreshRateSeconds,
            })
          );
        }
      };

      const onFix = (position: Position) => {
        hasHadFix = true;
        const sample = positionToTrackSample(position);
        const prev = samples.at(-1);
        if (shouldAcceptSample(prev, sample, minDistanceMeters)) {
          if (prev) totalDistance += sampleDistanceMeters(prev, sample);
          samples.push(sample);
        }
        locationProblem = null;
        showProblem();
        publish(ctx, {permissionError: false});

        // The first point is saved straight away, so that teammates see the
        // track begin without waiting for the save interval
        if (savedCount === 0) void autoSave();
        checkLimit();
      };

      const onLocationProblem = (err: unknown) => {
        logError(err);
        const isDenied = isPermissionDeniedError(err);
        publish(ctx, {permissionError: isDenied});
        if (isDenied && !hasHadFix) {
          end();
          reject(new Error('Location permission denied.'));
          return;
        }
        locationProblem = isDenied
          ? 'Location permission denied.'
          : 'Waiting for GPS signal…';
        showProblem();
      };

      // The first fix after starting or resuming is always a new one: an older
      // fix could be from before the user reached the start of this track.
      const startSampling = () => {
        stopSampling = locationSource.subscribe({
          intervalMs:
            Math.max(MIN_GPS_REFRESH_RATE_SECONDS, refreshRateSeconds) * 1000,
          enableHighAccuracy,
          timeoutMs,
          onFix,
          onProblem: onLocationProblem,
        });
      };

      const setPaused = (paused: boolean) => {
        isPaused = paused;
        locationProblem = null;
        ctx.setStatus(paused ? 'paused' : 'running');
        ctx.setControls(recordingControls(paused));
        showProblem();
        publish(ctx, {isPaused: paused});
      };

      const stop = async () => {
        end();
        hasStopped = true;
        ctx.reportProgress('Saving GPS track…');
        let error: Error | undefined;
        try {
          await saveTrack(ctx);
        } catch {
          error = new Error(FINAL_SAVE_FAILED);
          ctx.setHasUnsavedData(true);
        }
        if (isLimitReached) {
          ctx.alert(limitReachedAlert({label, maxPoints, saved: !error}));
        }
        if (error) reject(error);
        else resolve();
      };

      // Also while paused, in case the save made on pausing failed
      const saveTimer = setInterval(
        () => void autoSave(),
        Math.max(MIN_GPS_SAVE_INTERVAL_SECONDS, saveIntervalSeconds) * 1000
      );

      const unsubscribes = [
        ctx.onAction(async actionId => {
          if (hasEnded) return;
          if (actionId === 'pause' && !isPaused) {
            stopSampling();
            setPaused(true);
            await autoSave();
          } else if (actionId === 'resume' && isPaused) {
            setPaused(false);
            startSampling();
          } else if (actionId === 'save-now') {
            await autoSave();
          } else if (actionId === 'stop') {
            await stop();
          }
        }),
        ctx.onAppEvent('app:background', async () => {
          locationSource.appHidden();
          await autoSave();
        }),
        // Restarts location for every track that is not paused
        ctx.onAppEvent('app:foreground', () => locationSource.appVisible()),
      ];
      ctx.signal.addEventListener(
        'abort',
        () => {
          if (hasEnded) return;
          end();
          resolve();
        },
        {once: true}
      );

      startSampling();
    });

  return {
    initialMeta,
    run: async ctx => {
      if (!hasStopped) {
        await record(ctx);
        return;
      }
      // Retrying a failed final save: store what is left, don't record more
      ctx.setStatus('completing');
      try {
        await saveTrack(ctx);
      } catch {
        throw new Error(FINAL_SAVE_FAILED);
      }
    },
  };
}
