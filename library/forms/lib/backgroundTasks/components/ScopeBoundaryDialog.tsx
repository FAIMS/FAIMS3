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
import {BackgroundTaskSnapshot} from '../types';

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
}

/**
 * Prompts the user when navigation would leave the scope of one or more
 * active continuous background tasks (e.g. finishing a parent form while
 * `AudioRecorder` or `GPSTrack` is still recording).
 */
export const ScopeBoundaryDialog: React.FC<ScopeBoundaryDialogProps> = ({
  open,
  tasks,
  busy = false,
  onStay,
  onStopAndContinue,
  onKeepRunning,
}) => {
  const canKeepRunning =
    Boolean(onKeepRunning) &&
    tasks.length > 0 &&
    tasks.every(t => t.allowPromoteToNotebook);

  const heading =
    tasks.length === 1
      ? `${tasks[0].label} is still running`
      : `${tasks.length} background tasks are still running`;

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
          Leaving this form crosses the scope of the active task
          {tasks.length === 1 ? '' : 's'} below. Choose whether to stop and save
          before continuing
          {canKeepRunning ? ', keep running across the notebook,' : ''} or stay
          here.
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
                    {task.recordLabel && (
                      <Chip
                        size="small"
                        variant="outlined"
                        label={task.recordLabel}
                      />
                    )}
                  </Stack>
                }
                secondary={
                  task.progress?.label ??
                  (task.status === 'paused' ? 'Paused' : 'Running')
                }
              />
            </ListItem>
          ))}
        </List>
      </DialogContent>
      <DialogActions sx={{px: 3, pb: 2, flexWrap: 'wrap', gap: 1}}>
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
        <Button
          onClick={onStopAndContinue}
          disabled={busy}
          variant="contained"
          color="primary"
          startIcon={
            busy ? <CircularProgress size={16} color="inherit" /> : null
          }
        >
          {busy ? 'Saving…' : 'Stop & save, then continue'}
        </Button>
      </DialogActions>
    </Dialog>
  );
};
