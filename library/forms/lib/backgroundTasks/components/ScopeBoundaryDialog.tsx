// SPDX-License-Identifier: Apache-2.0
import React, {useState} from 'react';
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
import {useBackgroundTaskStore} from '../context';
import {describeTaskOrigin, getTaskOrigins} from '../taskOrigin';
import {BackgroundTaskSnapshot} from '../types';

/** Props for `ScopeBoundaryDialog`. */
export interface ScopeBoundaryDialogProps {
  /** Tasks that leaving would affect. Nothing is shown if there are none. */
  tasks: BackgroundTaskSnapshot[];
  /** Offer to carry on without stopping. Not possible outside the notebook. */
  canKeepRunning: boolean;
  onStay: () => void;
  /** Called once the user's choice has been carried out */
  onProceed: () => void;
  /** A task could not be saved, so the user should not leave */
  onSaveFailed: () => void;
}

/**
 * Asks what to do with tasks before the user goes somewhere they can't follow
 * (e.g. finishing a parent form while `GPSTrack` is still recording), or that
 * would lose data that a failed task has not saved. Then does it.
 */
export const ScopeBoundaryDialog: React.FC<ScopeBoundaryDialogProps> = ({
  tasks,
  canKeepRunning,
  onStay,
  onProceed,
  onSaveFailed,
}) => {
  const store = useBackgroundTaskStore();
  const [busy, setBusy] = useState(false);
  if (tasks.length === 0) return null;

  const saveAndProceed = async (toSave: BackgroundTaskSnapshot[]) => {
    setBusy(true);
    try {
      await store.stopAndCommitTaskIds(toSave.map(task => task.id));
    } catch {
      onSaveFailed();
      return;
    } finally {
      setBusy(false);
    }
    onProceed();
  };

  const keepRunning = () => {
    tasks.forEach(task => store.keepRunningInNotebook(task.id));
    onProceed();
  };

  const hasFailed = tasks.some(t => t.status === 'failed');
  const allFailed = tasks.every(t => t.status === 'failed');
  const stateText = allFailed
    ? 'not saved'
    : hasFailed
      ? 'still running or not saved'
      : 'still running';
  const saveLabel = allFailed
    ? 'Try saving again, then continue'
    : 'Stop & save, then continue';

  const offerKeepRunning = canKeepRunning && !hasFailed;

  const origins = getTaskOrigins(tasks);
  const heading =
    tasks.length === 1
      ? `${tasks[0].label} is ${stateText}`
      : `${tasks.length} background tasks are ${stateText}`;

  return (
    <Dialog
      open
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
            : `Leaving here affects the active task${tasks.length === 1 ? '' : 's'} below. Choose whether to stop and save before continuing${offerKeepRunning ? ', keep running across the notebook,' : ''} or stay here.`}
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
                    : (task.progress ??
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
        {offerKeepRunning && (
          <Button
            onClick={keepRunning}
            disabled={busy}
            variant="outlined"
            color="primary"
          >
            Keep running
          </Button>
        )}
        {hasFailed && (
          <Button
            onClick={() =>
              saveAndProceed(tasks.filter(task => task.status !== 'failed'))
            }
            disabled={busy}
            variant="outlined"
            color="error"
          >
            Discard unsaved, then continue
          </Button>
        )}
        <Button
          onClick={() => saveAndProceed(tasks)}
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
