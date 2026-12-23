// SPDX-License-Identifier: Apache-2.0
import {Capacitor} from '@capacitor/core';
import {BaseFieldParametersSchema, logError} from '@faims3/data-model';
import CancelIcon from '@mui/icons-material/Cancel';
import DeleteIcon from '@mui/icons-material/Delete';
import MicIcon from '@mui/icons-material/Mic';
import UploadFileIcon from '@mui/icons-material/UploadFile';
import {
  Alert,
  Box,
  Button,
  IconButton,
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
import {
  AudioRecordingTaskMeta,
  createAudioRecordingRun,
  formatDuration,
} from './recordingTask';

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

/** Lock shared by every audio field, as only one can use the microphone. */
const AUDIO_EXCLUSIVE_KEY = 'microphone';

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
  onAction: (actionId: string) => void | Promise<void>;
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
  onAction,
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
        {isRecording && (
          <>
            <RecordingButtons
              isPaused={isPaused}
              isSaving={isSaving}
              stopLabel="Stop"
              onAction={onAction}
            />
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
          Recording continues across sections and child forms
          {/* A hidden browser tab keeps recording, but a native app can't */}
          {Capacitor.isNativePlatform() &&
            ', but pauses while you are out of the app'}
          .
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
  const storedIds = (state.value?.attachments || []).map(
    att => att.attachmentId
  );
  const loadedFiles = useAttachments(storedIds, attachmentService);
  // `attachments` is newest first and `data` is oldest first, so match by ID.
  // By position, a row would play one recording and remove another.
  const recordings = attachmentIds.map(attachmentId => ({
    attachmentId,
    file: loadedFiles[storedIds.indexOf(attachmentId)],
  }));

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

    try {
      start({
        ...RECORDING_TASK_OPTIONS,
        recordId,
        formId,
        fieldId,
        label: label || 'Audio Recording',
        formLabel,
        recordLabel,
        fieldLabel: label || fieldId,
        typeBadge: {label: 'Audio', icon: <MicIcon />},
        dedupeKey: `audio:${recordId}:${fieldId}`,
        exclusiveKey: AUDIO_EXCLUSIVE_KEY,
        controls: recordingControls(false, {canDiscard: true}),
        initialMeta: {
          elapsedMs: 0,
          isPaused: false,
          isSaving: false,
        },
        run: createAudioRecordingRun({
          label: label || 'Audio Recording',
          bitRate,
          sampleRate,
        }),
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

        {activeTask?.degradedReason && (
          <Alert severity="warning" sx={{mb: 1.5}}>
            {activeTask.degradedReason}
          </Alert>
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
          onAction={dispatchAction}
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
            {recordings.map(({attachmentId, file}, idx) => (
              <Box
                key={attachmentId}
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
                      onClick={() => handleRemove(attachmentId)}
                    >
                      <DeleteIcon fontSize="small" />
                    </IconButton>
                  )}
                </Box>
                {file?.data?.url && (
                  <audio
                    controls
                    controlsList="nodownload"
                    src={file.data.url}
                    style={{width: '100%'}}
                    preload="metadata"
                  />
                )}
                {file?.isLoading && (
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
