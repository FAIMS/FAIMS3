// SPDX-License-Identifier: Apache-2.0
import BlockIcon from '@mui/icons-material/Block';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import ErrorIcon from '@mui/icons-material/Error';
import PauseIcon from '@mui/icons-material/Pause';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import {Box, CircularProgress} from '@mui/material';
import React from 'react';
import {BackgroundTaskSnapshot} from '../types';

/** A task's state in a word or two, worded to suit any type of task. */
export function getTaskStatusLabel(task: BackgroundTaskSnapshot): string {
  switch (task.status) {
    case 'running':
      return task.problem ? 'Needs attention' : 'Running';
    case 'paused':
      return 'Paused';
    case 'completing':
      return 'Finishing';
    case 'completed':
      return 'Saved';
    case 'failed':
      return 'Failed';
    case 'cancelled':
      return 'Discarded';
  }
}

/** What a task is doing right now, if there is more to say than its status. */
export function getTaskActivity(
  task: BackgroundTaskSnapshot
): string | undefined {
  return (
    task.progress ?? (task.status === 'completing' ? 'Saving…' : undefined)
  );
}

/**
 * Icon for a task's status, shared by the bar and the drawer. Decorative, so
 * show or label it with `getTaskStatusLabel` too.
 */
export const TaskStatusIcon: React.FC<{task: BackgroundTaskSnapshot}> = ({
  task,
}) => {
  const sx = {flexShrink: 0};
  if (task.problem) {
    return <WarningAmberIcon fontSize="small" color="warning" sx={sx} />;
  }
  switch (task.status) {
    case 'failed':
      return <ErrorIcon fontSize="small" color="error" sx={sx} />;
    case 'paused':
      return <PauseIcon fontSize="small" color="action" sx={sx} />;
    case 'completed':
      return <CheckCircleIcon fontSize="small" color="success" sx={sx} />;
    case 'cancelled':
      return <BlockIcon fontSize="small" color="disabled" sx={sx} />;
    case 'running':
      return <RunningDot />;
    case 'completing':
      return <CircularProgress size={16} aria-hidden sx={sx} />;
  }
};

const RunningDot: React.FC = () => (
  <Box
    aria-hidden
    sx={{
      width: 10,
      height: 10,
      borderRadius: '50%',
      bgcolor: 'error.main',
      flexShrink: 0,
      '@keyframes bgTaskPulse': {
        '0%': {opacity: 1, transform: 'scale(1)'},
        '50%': {opacity: 0.35, transform: 'scale(0.85)'},
        '100%': {opacity: 1, transform: 'scale(1)'},
      },
      animation: 'bgTaskPulse 1.4s ease-in-out infinite',
    }}
  />
);
