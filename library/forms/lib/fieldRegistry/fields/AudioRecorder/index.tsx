// SPDX-License-Identifier: Apache-2.0
import {Capacitor} from '@capacitor/core';
import {CapacitorAudioRecorder} from '@capgo/capacitor-audio-recorder';
import {BaseFieldParametersSchema, logError} from '@faims3/data-model';
import CancelIcon from '@mui/icons-material/Cancel';
import DeleteIcon from '@mui/icons-material/Delete';
import MicIcon from '@mui/icons-material/Mic';
import PauseIcon from '@mui/icons-material/Pause';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import StopIcon from '@mui/icons-material/Stop';
import UploadFileIcon from '@mui/icons-material/UploadFile';
import {
  Box,
  Button,
  CircularProgress,
  IconButton,
  Paper,
  Stack,
  Typography,
  useTheme,
} from '@mui/material';
import React, {useCallback, useMemo, useState} from 'react';
import {z} from 'zod';
import {
  TaskControlAction,
  TaskRunContext,
  useBackgroundProcess,
} from '../../../backgroundTasks';
import {FailedTaskAlert} from '../../../backgroundTasks/components/FailedTaskAlert';
import {
  FullFormConfig,
  FullFormManagerConfig,
} from '../../../formModule/formManagers/types';
import {FormFieldContextProps} from '../../../formModule/types';
import {useAttachments} from '../../../hooks/useAttachment';
import {AudioRecorderRender} from '../../../rendering/fields/view/specialised/AudioRecorder';
import {schemaWithAbsent} from '../../../validationModule/readableErrors';
import {FieldInfo} from '../../types';
import FieldWrapper from '../wrappers/FieldWrapper';

// ============================================================================
// Types & Schema
// ============================================================================

const audioRecorderPropsSchema = BaseFieldParametersSchema.extend({
  maximumNumberOfRecordings: z.number().optional().default(0),
  bitRate: z.number().optional(),
  sampleRate: z.number().optional(),
});

type AudioRecorderProps = z.infer<typeof audioRecorderPropsSchema>;
type AudioRecorderFieldProps = AudioRecorderProps & FormFieldContextProps;

interface FullAudioRecorderFieldProps extends AudioRecorderFieldProps {
  config: FullFormConfig;
}

/** Live state that a recording task publishes for the field to display. */
interface AudioRecordingTaskMeta {
  elapsedMs: number;
  isPaused: boolean;
  isSaving: boolean;
}

/** Fallback MIME type and extension used when recording blob has no type */
const FALLBACK_MIME = 'audio/mp4';
const FALLBACK_EXT = 'm4a';
/** Lock shared by every audio field, as only one can use the microphone. */
const AUDIO_EXCLUSIVE_KEY = 'microphone';

// ============================================================================
// Helpers
// ============================================================================

/** Formats milliseconds as m:ss for display. */
function formatDuration(ms: number): string {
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

/** Converts plugin's stop result to Blob. */
async function blobFromResult(result: {
  blob?: Blob;
  uri?: string;
}): Promise<Blob | null> {
  if (result.blob) return result.blob;
  if (result.uri) {
    const src = Capacitor.convertFileSrc(result.uri);
    const response = await fetch(src);
    return await response.blob();
  }
  return null;
}

function recordingControls(isPaused: boolean): TaskControlAction[] {
  return [
    isPaused
      ? {id: 'resume', label: 'Resume', icon: 'resume', color: 'primary'}
      : {id: 'pause', label: 'Pause', icon: 'pause', color: 'inherit'},
    {id: 'stop', label: 'Stop & Save', icon: 'stop', color: 'error'},
    {id: 'cancel', label: 'Discard', icon: 'cancel', color: 'inherit'},
  ];
}

// ============================================================================
// Preview
// ============================================================================

const AudioRecorderPreview: React.FC<AudioRecorderFieldProps> = props => {
  const {label, helperText, required, advancedHelperText} = props;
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
          padding: theme.spacing(4),
          textAlign: 'center',
          bgcolor: theme.palette.grey[100],
          borderRadius: theme.spacing(2),
          marginTop: theme.spacing(2),
        }}
      >
        <UploadFileIcon sx={{fontSize: 48, color: 'text.secondary', mb: 2}} />
        <Typography variant="h6" gutterBottom>
          Audio Recorder (Preview Mode)
        </Typography>
        <Typography variant="body2" color="text.secondary">
          No recordings captured
        </Typography>
      </Paper>
    </FieldWrapper>
  );
};

// ============================================================================
// Recording Controls (inline; cross-section/child controls live in BackgroundTaskBar)
// ============================================================================

interface RecordingControlsProps {
  isRecording: boolean;
  isPaused: boolean;
  isSaving: boolean;
  elapsed: number;
  disabled: boolean;
  atLimit: boolean;
  lockedByOther: boolean;
  lockOwnerLabel?: string;
  onStart: () => void;
  onPause: () => void;
  onResume: () => void;
  onStop: () => void;
  onCancel: () => void;
}

const RecordingControls: React.FC<RecordingControlsProps> = ({
  isRecording,
  isPaused,
  isSaving,
  elapsed,
  disabled,
  atLimit,
  lockedByOther,
  lockOwnerLabel,
  onStart,
  onPause,
  onResume,
  onStop,
  onCancel,
}) => {
  return (
    <Box>
      <Stack
        direction="row"
        spacing={1}
        sx={{alignItems: 'center', flexWrap: 'wrap'}}
      >
        {!isRecording && (
          <Button
            variant="contained"
            color="primary"
            startIcon={<MicIcon />}
            disabled={disabled || atLimit || lockedByOther}
            onClick={onStart}
          >
            Record
          </Button>
        )}
        {isRecording && !isPaused && (
          <Button
            variant="outlined"
            startIcon={<PauseIcon />}
            disabled={isSaving}
            onClick={onPause}
          >
            Pause
          </Button>
        )}
        {isRecording && isPaused && (
          <Button
            variant="outlined"
            startIcon={<PlayArrowIcon />}
            disabled={isSaving}
            onClick={onResume}
          >
            Resume
          </Button>
        )}
        {isRecording && (
          <>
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
              onClick={onStop}
            >
              {isSaving ? 'Saving…' : 'Stop'}
            </Button>
            <Button
              variant="text"
              startIcon={<CancelIcon />}
              disabled={isSaving}
              onClick={onCancel}
            >
              Cancel
            </Button>
            <Typography
              variant="body2"
              sx={{fontFamily: 'monospace', minWidth: 48}}
            >
              {formatDuration(elapsed)}
            </Typography>
          </>
        )}
      </Stack>

      {isRecording && (
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{display: 'block', mt: 1}}
        >
          Recording continues in the background across sections and child forms.
        </Typography>
      )}

      {lockedByOther && !isRecording && (
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{display: 'block', mt: 1}}
        >
          {lockOwnerLabel
            ? `"${lockOwnerLabel}" is currently using the microphone.`
            : 'Another audio field is currently recording.'}
        </Typography>
      )}
    </Box>
  );
};

// ============================================================================
// Full mode
// ============================================================================

const AudioRecorderFull: React.FC<FullAudioRecorderFieldProps> = props => {
  const {
    label,
    helperText,
    required,
    advancedHelperText,
    disabled = false,
    maximumNumberOfRecordings: maxRecordings = 0,
    bitRate,
    sampleRate,
    state,
    fieldId,
    setFieldData,
    removeAttachment,
  } = props;

  const managerConfig = props.config as FullFormManagerConfig;
  const {recordId, formId, formLabel, recordLabel} = managerConfig.taskContext;

  const [localError, setLocalError] = useState<string | null>(null);

  const {
    activeTask,
    failedTask,
    lockOwner,
    isLockedByOther,
    start,
    dispatchAction,
    stop,
    cancel,
    retry,
    dismissFailed,
  } = useBackgroundProcess<AudioRecordingTaskMeta, string[]>({
    recordId,
    fieldId,
    exclusiveKey: AUDIO_EXCLUSIVE_KEY,
  });

  const isRecording = Boolean(activeTask);
  // A failed save leaves audio that only the failed task still holds
  const hasUnsavedFailure = failedTask?.hasUnsavedData ?? false;
  const isPaused = activeTask?.meta.isPaused ?? false;
  const isSaving =
    activeTask?.meta.isSaving === true || activeTask?.status === 'completing';
  const elapsed = activeTask?.meta.elapsedMs ?? 0;

  const attachmentIds = (state.value?.data as string[]) ?? [];
  const atLimit = maxRecordings > 0 && attachmentIds.length >= maxRecordings;

  const attachmentService = useMemo(
    () => props.config.attachmentEngine(),
    [props.config]
  );
  const loadedFiles = useAttachments(
    (state.value?.attachments || []).map(att => att.attachmentId),
    attachmentService
  );

  /** Registers a lineage-scoped background recording task. */
  const handleStart = useCallback(() => {
    setLocalError(null);
    if (failedTask) {
      dismissFailed();
    }

    if (isLockedByOther) {
      setLocalError('Another audio field is currently recording.');
      return;
    }

    // Held outside `run` so a retry after a failed save still has the audio.
    let unsavedAudio: Blob | null = null;
    let attemptedId: string | null = null;

    const saveAudio = async (
      ctx: TaskRunContext<AudioRecordingTaskMeta, string[]>,
      audio: Blob
    ) => {
      ctx.setControls([]);
      ctx.updateMeta(prev => ({...prev, isPaused: false, isSaving: true}));
      ctx.reportProgress({
        mode: 'indeterminate',
        label: 'Saving audio recording…',
      });
      try {
        // An open form keeps the attachment even when its save fails, so in
        // that case save the form again rather than attaching a second copy.
        const stored = attemptedId ? await ctx.field.readData() : undefined;
        if (attemptedId && stored?.includes(attemptedId)) {
          await ctx.field.updateData(prev => [...(prev ?? [])], {
            commit: 'immediate',
          });
        } else {
          const mime = audio.type || FALLBACK_MIME;
          await ctx.field.storeAttachment({
            blob: audio,
            contentType: mime,
            type: 'file',
            fileFormat: extensionFromMime(mime),
            updateData: (prev, newId) => {
              attemptedId = newId;
              return [...(prev ?? []), newId];
            },
          });
        }
        unsavedAudio = null;
      } finally {
        ctx.updateMeta(prev => ({...prev, isSaving: false}));
      }
    };

    try {
      start({
        recordId,
        formId,
        fieldId,
        label: label || 'Audio Recording',
        formLabel,
        recordLabel,
        fieldLabel: label || fieldId,
        kind: 'continuous',
        scope: 'lineage',
        onLeaveScope: 'confirm',
        allowPromoteToNotebook: true,
        dedupeKey: `audio:${recordId}:${fieldId}`,
        exclusiveKey: AUDIO_EXCLUSIVE_KEY,
        conflictPolicy: 'reject',
        trayVisibility: 'always',
        controls: recordingControls(false),
        initialMeta: {
          elapsedMs: 0,
          isPaused: false,
          isSaving: false,
        },
        run: async ctx => {
          // Retrying a failed save: store that audio, don't record again
          if (unsavedAudio) {
            await saveAudio(ctx, unsavedAudio);
            return;
          }

          // Stop and cancel can arrive while permission is being asked for or
          // the recorder is starting, before there is anything to save.
          let endedEarly = false;
          const hasEnded = () => endedEarly || ctx.signal.aborted;

          /** @returns Whether recording is under way */
          const startRecorder = async (): Promise<boolean> => {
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

              // Clear any leftover native recorder state before starting
              try {
                await CapacitorAudioRecorder.cancelRecording();
              } catch {
                // Safe to ignore when no recording is active
              }
              if (hasEnded()) return false;

              await CapacitorAudioRecorder.startRecording({
                bitRate,
                sampleRate,
              });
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

          const starting = startRecorder();
          const unsubStarting = ctx.onAction(async actionId => {
            if (actionId !== 'stop' && actionId !== 'cancel') return;
            endedEarly = true;
            // Hold the microphone lock until the recorder has been released
            await starting.catch(() => undefined);
          });
          const isStarted = await starting.finally(unsubStarting);
          if (!isStarted) return;

          let accumulatedMs = 0;
          let segmentStart = Date.now();
          let paused = false;
          let finished = false;
          let tickTimer: ReturnType<typeof setInterval> | null = null;

          const clearTick = () => {
            if (tickTimer !== null) {
              clearInterval(tickTimer);
              tickTimer = null;
            }
          };

          const currentElapsed = () =>
            paused
              ? accumulatedMs
              : accumulatedMs + (Date.now() - segmentStart);

          const publishElapsed = () => {
            const ms = currentElapsed();
            ctx.updateMeta(prev => ({
              ...prev,
              elapsedMs: ms,
              isPaused: paused,
            }));
            ctx.reportProgress({
              mode: 'indeterminate',
              label: `${paused ? 'Paused' : 'Recording'} · ${formatDuration(ms)}`,
            });
          };

          const startTick = () => {
            clearTick();
            publishElapsed();
            // Checked often to stay on time, but only published when the time
            // shown changes, as every recording field re-renders with it
            let shownSecond = Math.floor(currentElapsed() / 1000);
            tickTimer = setInterval(() => {
              const second = Math.floor(currentElapsed() / 1000);
              if (second === shownSecond) return;
              shownSecond = second;
              publishElapsed();
            }, 250);
          };

          startTick();

          await new Promise<void>((resolve, reject) => {
            const finalizeStop = async () => {
              if (finished) return;
              finished = true;
              clearTick();
              const finalElapsed = currentElapsed();
              ctx.updateMeta(prev => ({
                ...prev,
                elapsedMs: finalElapsed,
                isPaused: false,
                isSaving: true,
              }));
              ctx.setControls([]);
              ctx.reportProgress({
                mode: 'indeterminate',
                label: 'Saving audio recording…',
              });

              try {
                const result = await CapacitorAudioRecorder.stopRecording();
                const blob = await blobFromResult(result);
                if (!blob) {
                  throw new Error('Recording produced no audio.');
                }
                const typedBlob =
                  blob.type && blob.type.length > 0
                    ? blob
                    : new Blob([blob], {type: FALLBACK_MIME});

                unsavedAudio = typedBlob;
                ctx.setHasUnsavedData(true);
                await saveAudio(ctx, typedBlob);
                resolve();
              } catch (err) {
                logError(err);
                reject(
                  err instanceof Error
                    ? err
                    : new Error('Failed to save recording.')
                );
              }
            };

            const finalizeCancel = async () => {
              if (finished) return;
              finished = true;
              clearTick();
              try {
                await CapacitorAudioRecorder.cancelRecording();
              } catch {
                // Safe to ignore
              }
              resolve();
            };

            const unsubAction = ctx.onAction(async actionId => {
              if (finished) return;
              if (actionId === 'pause' && !paused) {
                try {
                  await CapacitorAudioRecorder.pauseRecording();
                  // Stopped or discarded in the meantime
                  if (finished) return;
                  accumulatedMs += Date.now() - segmentStart;
                  paused = true;
                  clearTick();
                  ctx.setStatus('paused');
                  ctx.setControls(recordingControls(true));
                  publishElapsed();
                } catch (err) {
                  logError(err);
                  ctx.setDegraded('Could not pause recording.');
                }
              } else if (actionId === 'resume' && paused) {
                try {
                  await CapacitorAudioRecorder.resumeRecording();
                  if (finished) return;
                  segmentStart = Date.now();
                  paused = false;
                  ctx.setDegraded(null);
                  ctx.setStatus('running');
                  ctx.setControls(recordingControls(false));
                  startTick();
                } catch (err) {
                  logError(err);
                  ctx.setDegraded('Could not resume recording.');
                }
              } else if (actionId === 'stop') {
                unsubAction();
                await finalizeStop();
              } else if (actionId === 'cancel') {
                unsubAction();
                await finalizeCancel();
              }
            });

            ctx.signal.addEventListener(
              'abort',
              () => {
                unsubAction();
                void finalizeCancel();
              },
              {once: true}
            );
          });
        },
      });
    } catch (e) {
      logError(e);
      setLocalError(
        e instanceof Error ? e.message : 'Failed to start recording.'
      );
    }
  }, [
    failedTask,
    dismissFailed,
    isLockedByOther,
    start,
    recordId,
    formId,
    fieldId,
    label,
    formLabel,
    recordLabel,
    bitRate,
    sampleRate,
  ]);

  const handlePause = useCallback(() => {
    void dispatchAction('pause');
  }, [dispatchAction]);

  const handleResume = useCallback(() => {
    void dispatchAction('resume');
  }, [dispatchAction]);

  const handleStop = useCallback(() => {
    void stop();
  }, [stop]);

  const handleCancel = useCallback(() => {
    void cancel();
  }, [cancel]);

  const handleRetry = useCallback(() => {
    retry().catch(e => {
      logError(e);
      setLocalError(e instanceof Error ? e.message : 'Failed to retry.');
    });
  }, [retry]);

  /** Removes a saved recording by attachment ID. */
  const handleRemove = useCallback(
    (attachmentId: string) => {
      removeAttachment({attachmentId});
      setFieldData((prev: string[] | undefined) =>
        (prev ?? []).filter(id => id !== attachmentId)
      );
      setLocalError(null);
    },
    [removeAttachment, setFieldData]
  );

  // FailedTaskAlert says what went wrong with a failed task
  let relevantErrors = state.meta.errors as unknown as string[];
  if (localError) {
    relevantErrors = [...relevantErrors, localError];
  }

  return (
    <FieldWrapper
      heading={label}
      subheading={helperText}
      required={required}
      advancedHelperText={advancedHelperText}
      errors={relevantErrors}
    >
      <Box sx={{width: '100%'}}>
        {failedTask && (
          <FailedTaskAlert
            task={failedTask}
            fallbackMessage="Audio recording failed."
            onRetry={handleRetry}
            onDismiss={dismissFailed}
          />
        )}

        <RecordingControls
          isRecording={isRecording}
          isPaused={isPaused}
          isSaving={isSaving}
          elapsed={elapsed}
          disabled={disabled || hasUnsavedFailure}
          atLimit={atLimit}
          lockedByOther={isLockedByOther}
          lockOwnerLabel={lockOwner?.label}
          onStart={handleStart}
          onPause={handlePause}
          onResume={handleResume}
          onStop={handleStop}
          onCancel={handleCancel}
        />

        {atLimit && (
          <Typography variant="caption" color="text.secondary" sx={{mt: 1}}>
            Maximum of {maxRecordings} recording
            {maxRecordings === 1 ? '' : 's'} reached.
          </Typography>
        )}

        {attachmentIds.length > 0 && (
          <Stack spacing={1} sx={{mt: 2}}>
            <Typography variant="subtitle2">
              Recordings ({attachmentIds.length})
            </Typography>
            {loadedFiles.map((file, idx) => (
              <Box
                key={attachmentIds[idx]}
                sx={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 1,
                  border: 1,
                  borderColor: 'divider',
                  borderRadius: 1,
                  p: 1,
                }}
              >
                <Box sx={{display: 'flex', alignItems: 'center', gap: 1}}>
                  <MicIcon fontSize="small" color="action" />
                  <Typography variant="body2" sx={{flexGrow: 1}}>
                    {`Recording ${idx + 1}`}
                  </Typography>
                  {!disabled && (
                    <IconButton
                      aria-label="Remove recording"
                      size="small"
                      color="error"
                      onClick={() => handleRemove(attachmentIds[idx])}
                    >
                      <DeleteIcon fontSize="small" />
                    </IconButton>
                  )}
                </Box>
                {file.data?.url && (
                  <audio
                    controls
                    controlsList="nodownload"
                    src={file.data.url}
                    style={{width: '100%'}}
                    preload="metadata"
                  />
                )}
                {file.isLoading && (
                  <Typography variant="caption" color="text.secondary">
                    Loading...
                  </Typography>
                )}
              </Box>
            ))}
          </Stack>
        )}
      </Box>
    </FieldWrapper>
  );
};

// ============================================================================
// Main export — routes to preview or full mode
// ============================================================================

/** AudioRecorder field component — routes to preview or full mode. */
export const AudioRecorder: React.FC<AudioRecorderFieldProps> = props => {
  if (props.config.mode === 'preview') {
    return <AudioRecorderPreview {...props} />;
  } else if (props.config.mode === 'full') {
    return (
      <AudioRecorderFull {...props} config={props.config as FullFormConfig} />
    );
  }
  return null;
};

// ============================================================================
// Field registration
// ============================================================================

/** Field specification for registering the AudioRecorder component. */
export const audioRecorderFieldSpec: FieldInfo<AudioRecorderFieldProps> = {
  namespace: 'faims-custom',
  name: 'AudioRecorder',
  returns: 'faims-attachment::Files',
  component: AudioRecorder,
  fieldPropsSchema: audioRecorderPropsSchema,
  fieldDataSchemaFunction: (props: AudioRecorderProps) => {
    const max = props.maximumNumberOfRecordings ?? 0;
    let base = z.array(z.string(), {error: 'Add a valid recording'});
    if (props.required) {
      base = base.min(1, {
        message: 'At least one audio recording is required.',
      });
    }
    if (max > 0) {
      base = base.max(max, {
        message: `Maximum ${max} recording${max === 1 ? '' : 's'} allowed.`,
      });
    }
    return schemaWithAbsent([], base);
  },
  view: {
    component: AudioRecorderRender,
    config: {},
    attributes: {singleColumn: true},
  },
};
