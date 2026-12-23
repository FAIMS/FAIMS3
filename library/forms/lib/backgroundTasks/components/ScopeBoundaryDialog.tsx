// SPDX-License-Identifier: Apache-2.0
import React from 'react';
import {
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  List,
  ListItem,
  ListItemText,
  Stack,
  Typography,
} from '@mui/material';
import {
  BackgroundTaskSnapshot,
  describeTaskOrigin,
  getTaskOrigins,
} from '../types';

/** Props for `ScopeBoundaryDialog`; `tasks` are those the navigation would affect. */
export interface ScopeBoundaryDialogProps {
  open: boolean;
  tasks: BackgroundTaskSnapshot[];
  /** True while stopping/flushing tasks before continuing navigation */
  busy?: boolean;
  /** Keep the user on the current screen */
  onStay: () => void;
  /** Stop and save every crossing task, then proceed with navigation */
  onStopAndContinue: () => void;
  /**
   * Optional: promote eligible tasks to `notebook` scope and continue without
   * stopping them. Shown only when every crossing task permits promotion.
   */
  onKeepRunning?: () => void;
  /**
   * Optional: drop the data of tasks that failed to save, stop and save the
   * rest, then proceed. Shown only when a listed task has failed.
   */
  onDiscardAndContinue?: () => void;
}

/**
 * Prompts the user when navigation would leave the scope of one or more
 * active continuous background tasks (e.g. finishing a parent form while
 * `AudioRecorder` or `GPSTrack` is still recording), or would lose data that a
 * failed task has not saved.
 */
export const ScopeBoundaryDialog: React.FC<ScopeBoundaryDialogProps> = ({
  open,
  tasks,
  busy = false,
  onStay,
  onStopAndContinue,
  onKeepRunning,
  onDiscardAndContinue,
}) => {
  const hasFailed = tasks.some(t => t.status === 'failed');
  const allFailed = tasks.length > 0 && tasks.every(t => t.status === 'failed');
  const stateText = allFailed
    ? 'not saved'
    : hasFailed
      ? 'still running or not saved'
      : 'still running';
  const saveLabel = allFailed
    ? 'Try saving again, then continue'
    : 'Stop & save, then continue';

  const canKeepRunning =
    Boolean(onKeepRunning) &&
    tasks.length > 0 &&
    !hasFailed &&
    tasks.every(t => t.allowPromoteToNotebook);

  const origins = getTaskOrigins(tasks);
  const heading =
    tasks.length === 1
      ? `${tasks[0].label} is ${stateText}`
      : `${tasks.length} background tasks are ${stateText}`;

  return (
    <Dialog
      open={open}
      onClose={busy ? undefined : onStay}
      maxWidth="sm"
      fullWidth
      data-testid="scope-boundary-dialog"
    >
      <DialogTitle>{heading}</DialogTitle>
      <DialogContent>
        <Typography variant="body2" color="text.secondary" sx={{mb: 1.5}}>
          {hasFailed
            ? 'Anything that is not saved will be lost if you leave. Try saving again, discard it, or stay here.'
            : `Leaving here affects the active task${tasks.length === 1 ? '' : 's'} below. Choose whether to stop and save before continuing${canKeepRunning ? ', keep running across the notebook,' : ''} or stay here.`}
        </Typography>

        <List dense disablePadding>
          {tasks.map(task => (
            <ListItem
              key={task.id}
              disableGutters
              divider
              sx={{alignItems: 'flex-start'}}
            >
              <ListItemText
                primary={
                  <Stack
                    direction="row"
                    spacing={1}
                    sx={{alignItems: 'center', flexWrap: 'wrap'}}
                  >
                    <Typography variant="body2" sx={{fontWeight: 600}}>
                      {task.label}
                    </Typography>
                    <Chip
                      size="small"
                      variant="outlined"
                      label={describeTaskOrigin(
                        origins.get(task.recordId) ?? {}
                      )}
                    />
                  </Stack>
                }
                secondary={
                  task.status === 'failed'
                    ? (task.error ?? 'Not saved')
                    : (task.progress?.label ??
                      (task.status === 'paused' ? 'Paused' : 'Running'))
                }
              />
            </ListItem>
          ))}
        </List>
      </DialogContent>
      <DialogActions
        disableSpacing
        sx={{px: 3, pb: 2, flexWrap: 'wrap', gap: 1}}
      >
        <Button onClick={onStay} disabled={busy} variant="text">
          Stay on form
        </Button>
        {canKeepRunning && onKeepRunning && (
          <Button
            onClick={onKeepRunning}
            disabled={busy}
            variant="outlined"
            color="primary"
          >
            Keep running
          </Button>
        )}
        {hasFailed && onDiscardAndContinue && (
          <Button
            onClick={onDiscardAndContinue}
            disabled={busy}
            variant="outlined"
            color="error"
          >
            Discard unsaved, then continue
          </Button>
        )}
        <Button
          onClick={onStopAndContinue}
          disabled={busy}
          variant="contained"
          color="primary"
          startIcon={
            busy ? <CircularProgress size={16} color="inherit" /> : null
          }
        >
          {busy ? 'Saving…' : saveLabel}
        </Button>
      </DialogActions>
    </Dialog>
  );
};
