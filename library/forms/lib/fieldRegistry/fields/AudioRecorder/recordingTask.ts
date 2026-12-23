// SPDX-License-Identifier: Apache-2.0
import {Capacitor} from '@capacitor/core';
import {
  CapacitorAudioRecorder,
  RecordingStatus,
  type StopRecordingResult,
} from '@capgo/capacitor-audio-recorder';
import {logError} from '@faims3/data-model';
import {recordingControls, TaskRunContext} from '../../../backgroundTasks';

/** Live state that a recording task publishes for the field to display. */
export interface AudioRecordingTaskMeta {
  elapsedMs: number;
  isPaused: boolean;
  isSaving: boolean;
}

type AudioTaskContext = TaskRunContext<AudioRecordingTaskMeta, string[]>;

/** How a recording ended, unless it was discarded. */
interface EndedRecording {
  result: Promise<StopRecordingResult>;
  /** The device ended it, rather than the user */
  endedEarly: boolean;
}

/** Fallback MIME type and extension used when recording blob has no type */
const FALLBACK_MIME = 'audio/mp4';
const FALLBACK_EXT = 'm4a';

// Limits on calls that could otherwise leave the task waiting forever. Passing
// one loses nothing, so the longer ones leave plenty of time for a long
// recording on a slow device.
const RECORDER_CALL_TIMEOUT_MS = 10_000;
const STOP_TIMEOUT_MS = 30_000;
const READ_TIMEOUT_MS = 60_000;
const SAVE_TIMEOUT_MS = 120_000;

/** How often the elapsed time is checked. */
const TICK_MS = 250;
/** A native app that has not ticked for this long was suspended. */
const SUSPENDED_GAP_MS = 5_000;

const RESUME_FAILED =
  'Recording is paused and could not resume. Press Resume to try again, or stop to save what you have.';

// ============================================================================
// Helpers
// ============================================================================

/** Formats milliseconds as m:ss for display. */
export function formatDuration(ms: number): string {
  const totalSeconds = Math.floor(Math.max(0, ms) / 1000);
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

/** Derives a file extension from a MIME type string. */
function extensionFromMime(mime: string): string {
  const baseMime = mime.split(';')[0].trim();
  const map: Record<string, string> = {
    'audio/webm': 'webm',
    'audio/ogg': 'ogg',
    'audio/mp4': 'm4a',
    'audio/mpeg': 'mp3',
    'audio/wav': 'wav',
  };
  return map[baseMime] ?? FALLBACK_EXT;
}

class TimeoutError extends Error {}

/**
 * Waits for `work`, rejecting with a `TimeoutError` if it takes too long. The
 * work is not stopped, and may still finish later.
 *
 * Counts ticks instead of using one long timer, so that time the app spends
 * suspended does not use up the limit.
 */
function withTimeout<T>(
  work: Promise<T>,
  timeoutMs: number,
  message: string
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let waitedMs = 0;
    const timer = setInterval(() => {
      waitedMs += 1000;
      if (waitedMs < timeoutMs) return;
      clearInterval(timer);
      reject(new TimeoutError(message));
    }, 1000);
    void work.then(resolve, reject).finally(() => clearInterval(timer));
  });
}

async function fetchBlob(uri: string): Promise<Blob> {
  const response = await fetch(Capacitor.convertFileSrc(uri));
  // Not `ok`, as iOS serves media files without a status
  if (response.status >= 400) {
    throw new Error('Could not read the recorded audio file.');
  }
  return await response.blob();
}

/** Converts plugin's stop result to a Blob, or null if it has no audio. */
async function blobFromResult({
  blob,
  uri,
}: StopRecordingResult): Promise<Blob | null> {
  const audio =
    blob ??
    (uri
      ? await withTimeout(
          fetchBlob(uri),
          READ_TIMEOUT_MS,
          'Reading the recorded audio is taking too long. Press Retry to try again.'
        )
      : null);
  if (!audio || audio.size === 0) return null;
  return audio.type ? audio : new Blob([audio], {type: FALLBACK_MIME});
}

// ============================================================================
// Recording
// ============================================================================

/**
 * Asks for permission and starts the recorder.
 *
 * @returns Whether recording is under way. It is not if the user stopped or
 *   discarded the task first, when there is nothing to save.
 */
async function startRecorder(
  ctx: AudioTaskContext,
  options: {bitRate?: number; sampleRate?: number}
): Promise<boolean> {
  let endedEarly = false;
  const hasEnded = () => endedEarly || ctx.signal.aborted;

  const start = async (): Promise<boolean> => {
    try {
      const perm = await CapacitorAudioRecorder.checkPermissions();
      if (hasEnded()) return false;
      if (perm.recordAudio !== 'granted') {
        const req = await CapacitorAudioRecorder.requestPermissions();
        if (hasEnded()) return false;
        if (req.recordAudio !== 'granted') {
          throw new Error('Microphone permission denied.');
        }
      }

      // Clear any leftover native recorder state before starting. Only if there
      // is some: on Android, cancelling an idle recorder deletes the file of
      // the last recording, which a failed task may still need.
      try {
        const {status} = await CapacitorAudioRecorder.getRecordingStatus();
        if (status !== RecordingStatus.Inactive) {
          await CapacitorAudioRecorder.cancelRecording();
        }
      } catch (err) {
        logError(err);
      }
      if (hasEnded()) return false;

      await CapacitorAudioRecorder.startRecording(options);
    } catch (err) {
      if (hasEnded()) return false;
      throw err;
    }
    if (!hasEnded()) return true;

    // Ended while the recorder was starting, so release the microphone
    try {
      await CapacitorAudioRecorder.cancelRecording();
    } catch (err) {
      logError(err);
    }
    return false;
  };

  const starting = start();
  const unsubscribe = ctx.onAction(async actionId => {
    if (actionId !== 'stop' && actionId !== 'cancel') return;
    endedEarly = true;
    // Hold the microphone lock until the recorder has been released
    await starting.catch(() => undefined);
  });
  return await starting.finally(unsubscribe);
}

/**
 * Follows a recording that has started until it is stopped or discarded, or the
 * device ends it. Native apps cannot record while in the background, so there
 * it is paused until the app returns.
 *
 * @returns How it ended, or null if it was discarded.
 * @throws if the device ended it and left no audio.
 */
function recordUntilEnded(
  ctx: AudioTaskContext
): Promise<EndedRecording | null> {
  const isNative = Capacitor.isNativePlatform();

  return new Promise((resolve, reject) => {
    let hasEnded = false;

    // What is wanted of the recorder: it should run unless either is true
    let userPaused = false;
    let isAway = isNative && document.visibilityState === 'hidden';
    // What the recorder last told us
    let recorderPaused = false;
    /** The recorder may have changed by itself, so ask it before going on */
    let needsCheck = false;
    let isSettling = false;
    let problem: string | null = null;

    let elapsedMs = 0;
    let countedUntil = Date.now();
    let isCounting = true;

    /** Adds the time since the last call to the total, if it was recorded. */
    const countTime = () => {
      const now = Date.now();
      const passed = now - countedUntil;
      const wasSuspended = isNative && passed > SUSPENDED_GAP_MS;
      if (isCounting && !wasSuspended) elapsedMs += passed;
      countedUntil = now;
    };

    let shownSecond = 0;
    const publishElapsed = () => {
      shownSecond = Math.floor(elapsedMs / 1000);
      ctx.updateMeta(prev => ({...prev, elapsedMs, isPaused: !isCounting}));
      ctx.reportProgress({
        mode: 'indeterminate',
        label: `${isCounting ? 'Recording' : 'Paused'} · ${formatDuration(elapsedMs)}`,
      });
    };

    // Checked often to stay on time, but only published when the time shown
    // changes, as every recording field re-renders with it
    const tickTimer = setInterval(() => {
      countTime();
      if (Math.floor(elapsedMs / 1000) !== shownSecond) publishElapsed();
    }, TICK_MS);

    /** Shows as recording only when the recorder is known to be running. */
    const showState = () => {
      if (hasEnded) return;
      countTime();
      const isPaused = userPaused || isAway || recorderPaused;
      isCounting = !isPaused;
      ctx.setStatus(isPaused ? 'paused' : 'running');
      ctx.setDegraded(problem);
      ctx.setControls(recordingControls(isPaused, {canDiscard: true}));
      publishElapsed();
    };

    /** @returns Whether this call is the one that ended the recording */
    const end = (): boolean => {
      if (hasEnded) return false;
      hasEnded = true;
      clearInterval(tickTimer);
      countTime();
      ctx.updateMeta(prev => ({...prev, elapsedMs}));
      unsubscribes.forEach(unsubscribe => unsubscribe());
      return true;
    };

    const checkRecorder = async () => {
      needsCheck = false;
      try {
        const {status} = await withTimeout(
          CapacitorAudioRecorder.getRecordingStatus(),
          RECORDER_CALL_TIMEOUT_MS,
          'The recorder did not report its status.'
        );
        if (status === RecordingStatus.Inactive) {
          // Any audio would have come with a 'recordingStopped' event, which
          // the recorder sends before it becomes inactive
          if (end()) {
            reject(
              new Error(
                'The device ended this recording, and its audio could not be recovered.'
              )
            );
          }
          return;
        }
        recorderPaused = status === RecordingStatus.Paused;
      } catch (err) {
        logError(err);
        // Can't tell, so don't claim to be recording
        recorderPaused = true;
        userPaused = true;
        problem = RESUME_FAILED;
      }
    };

    /** Pauses or resumes the recorder until it is doing what is wanted. */
    const settleRecorder = async () => {
      while (!hasEnded) {
        if (needsCheck && !isAway) {
          await checkRecorder();
          continue;
        }
        const shouldPause = userPaused || isAway;
        if (shouldPause === recorderPaused) return;
        try {
          await withTimeout(
            shouldPause
              ? CapacitorAudioRecorder.pauseRecording()
              : CapacitorAudioRecorder.resumeRecording(),
            RECORDER_CALL_TIMEOUT_MS,
            'The recorder did not respond.'
          );
          recorderPaused = shouldPause;
        } catch (err) {
          if (hasEnded) return;
          logError(err);
          needsCheck = isNative;
          // Tried again once the app returns
          if (isAway) return;
          if (!shouldPause) {
            userPaused = true;
            problem = RESUME_FAILED;
          } else if (userPaused) {
            userPaused = false;
            problem = 'Could not pause recording.';
          }
        }
      }
    };

    /**
     * Acts on a change to what is wanted. Only one call talks to the recorder
     * at a time, and it picks up changes made while it waits. That keeps
     * repeated app events and button presses from pausing or resuming twice.
     */
    const update = async () => {
      // Straight away, as the app may be suspended before the recorder answers
      showState();
      if (isSettling) return;
      isSettling = true;
      try {
        await settleRecorder();
      } finally {
        isSettling = false;
      }
      showState();
    };

    const unsubscribes = [
      ctx.onAction(async actionId => {
        if (actionId === 'stop') {
          // Not held up by a pause or resume under way: the recorder takes
          // calls in order
          const result = CapacitorAudioRecorder.stopRecording();
          if (end()) resolve({result, endedEarly: false});
        } else if (actionId === 'pause') {
          userPaused = true;
          problem = null;
          await update();
        } else if (actionId === 'resume') {
          userPaused = false;
          problem = null;
          // Pressing it means the user is here, even if no event said so
          isAway = false;
          needsCheck = isNative;
          await update();
        }
      }),
    ];

    const onDiscard = () => {
      if (!end()) return;
      CapacitorAudioRecorder.cancelRecording()
        .catch(logError)
        .finally(() => resolve(null));
    };
    ctx.signal.addEventListener('abort', onDiscard, {once: true});
    unsubscribes.push(() => ctx.signal.removeEventListener('abort', onDiscard));

    // A hidden browser tab keeps recording, so none of this applies there
    if (isNative) {
      const listeners = [
        CapacitorAudioRecorder.addListener('recordingStopped', result => {
          if (end()) {
            resolve({result: Promise.resolve(result), endedEarly: true});
          }
        }),
        CapacitorAudioRecorder.addListener('recordingError', ({message}) => {
          if (end()) reject(new Error(`Recording failed: ${message}`));
        }),
      ];
      unsubscribes.push(
        // The browser and the native app both report these, so they can repeat
        ctx.onAppEvent('app:background', async () => {
          if (isAway) return;
          isAway = true;
          await update();
        }),
        ctx.onAppEvent('app:foreground', async () => {
          if (!isAway) return;
          isAway = false;
          needsCheck = true;
          problem = null;
          await update();
        }),
        () =>
          listeners.forEach(listener => {
            listener.then(handle => handle.remove()).catch(logError);
          })
      );
    }

    void update();
  });
}

// ============================================================================
// Task
// ============================================================================

/**
 * Makes the `run` function for one recording. It keeps what was recorded until
 * that is stored, so running it again after a failure carries on with saving.
 */
export function createAudioRecordingRun({
  label,
  bitRate,
  sampleRate,
}: {
  label: string;
  bitRate?: number;
  sampleRate?: number;
}): (ctx: AudioTaskContext) => Promise<void> {
  /** Set once there is a recording to save */
  let recorded: EndedRecording | null = null;
  let audio: Blob | null = null;
  /** The save under way, or the one that succeeded */
  let saving: Promise<void> | null = null;
  let attemptedId: string | null = null;

  const loadAudio = async (
    ctx: AudioTaskContext,
    result: Promise<StopRecordingResult>
  ): Promise<Blob> => {
    const nothingToSave = () => {
      recorded = null;
      ctx.setHasUnsavedData(false);
    };
    let stopped: StopRecordingResult;
    try {
      stopped = await withTimeout(
        result,
        STOP_TIMEOUT_MS,
        'The recorder is taking too long to stop. Press Retry to check it again.'
      );
    } catch (err) {
      if (!(err instanceof TimeoutError)) nothingToSave();
      throw err;
    }
    const blob = await blobFromResult(stopped);
    if (!blob) {
      nothingToSave();
      throw new Error('Recording produced no audio.');
    }
    return blob;
  };

  const storeAudio = async (ctx: AudioTaskContext, blob: Blob) => {
    // An open form keeps the attachment even when its save fails, so in
    // that case save the form again rather than attaching a second copy.
    const stored = attemptedId ? await ctx.field.readData() : undefined;
    if (attemptedId && stored?.includes(attemptedId)) {
      await ctx.field.updateData(prev => [...(prev ?? [])], {
        commit: 'immediate',
      });
      return;
    }
    await ctx.field.storeAttachment({
      blob,
      contentType: blob.type,
      type: 'file',
      fileFormat: extensionFromMime(blob.type),
      updateData: (prev, newId) => {
        attemptedId = newId;
        return [...(prev ?? []), newId];
      },
    });
  };

  const saveRecording = async (
    ctx: AudioTaskContext,
    {result, endedEarly}: EndedRecording
  ) => {
    // Already so after Stop, but not on a retry or if the device ended it
    ctx.setStatus('completing');
    ctx.setControls([]);
    ctx.setHasUnsavedData(true);
    ctx.updateMeta(prev => ({...prev, isPaused: false, isSaving: true}));
    ctx.reportProgress({
      mode: 'indeterminate',
      label: 'Saving audio recording…',
    });
    try {
      // A save that timed out may yet finish. Wait for it again, as starting
      // another could attach the recording twice.
      if (!saving) {
        audio ??= await loadAudio(ctx, result);
        saving = storeAudio(ctx, audio);
        saving.then(
          () => {
            audio = null;
            ctx.setHasUnsavedData(false);
          },
          () => {
            saving = null;
          }
        );
      }
      await withTimeout(
        saving,
        SAVE_TIMEOUT_MS,
        'Saving the recording is taking too long. It has not been lost. Press Retry to check it again.'
      );
    } catch (err) {
      logError(err);
      throw err instanceof Error ? err : new Error('Failed to save recording.');
    } finally {
      ctx.updateMeta(prev => ({...prev, isSaving: false}));
    }
    if (endedEarly) {
      void ctx.alert({
        severity: 'warning',
        title: 'Recording ended early',
        message: `The device stopped recording "${label}". What was recorded up to then has been saved.`,
        outlivesTask: true,
      });
    }
  };

  return async ctx => {
    // Retrying a failed save: store that audio, don't record again
    if (recorded) {
      await saveRecording(ctx, recorded);
      return;
    }

    if (!(await startRecorder(ctx, {bitRate, sampleRate}))) return;
    const ended = await recordUntilEnded(ctx);
    if (!ended) return;

    recorded = ended;
    await saveRecording(ctx, recorded);
  };
}
