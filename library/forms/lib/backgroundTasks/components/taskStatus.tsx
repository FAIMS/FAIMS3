// SPDX-License-Identifier: Apache-2.0
import BlockIcon from '@mui/icons-material/Block';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import ErrorIcon from '@mui/icons-material/Error';
import PauseIcon from '@mui/icons-material/Pause';
import ScheduleIcon from '@mui/icons-material/Schedule';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import {Box, CircularProgress} from '@mui/material';
import React from 'react';
import {BackgroundTaskSnapshot, isActiveTaskStatus} from '../types';

/** A task's state in a word or two, worded to suit any type of task. */
export function getTaskStatusLabel(task: BackgroundTaskSnapshot): string {
  switch (task.status) {
    case 'queued':
      return 'Waiting';
    case 'running':
      return task.kind === 'continuous' ? 'Running' : 'In progress';
    case 'paused':
      return 'Paused';
    case 'degraded':
      return 'Needs attention';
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
    task.progress?.label ??
    (task.status === 'completing' ? 'Saving…' : undefined)
  );
}

/** A progress bar to show; without a `value` it is indeterminate. */
export interface TaskProgressBar {
  /** Whole percentage, 0..100 */
  value?: number;
}

/**
 * The progress bar for a task, or undefined if one would mean nothing. An
 * open-ended recording has no end to move towards, so a moving bar only makes
 * it look as if something is loading.
 */
export function getTaskProgressBar(
  task: BackgroundTaskSnapshot
): TaskProgressBar | undefined {
  if (!isActiveTaskStatus(task.status)) return undefined;
  const {mode, value} = task.progress ?? {};
  if (mode === 'determinate' && value !== undefined && Number.isFinite(value)) {
    return {value: Math.round(Math.min(100, Math.max(0, value)))};
  }
  const isWorkingToEnd =
    task.status === 'completing' ||
    (task.kind === 'finite' &&
      task.status !== 'queued' &&
      task.status !== 'paused');
  return isWorkingToEnd ? {} : undefined;
}

/**
 * Icon for a task's status, shared by the bar and the drawer. Decorative, so
 * show or label it with `getTaskStatusLabel` too.
 */
export const TaskStatusIcon: React.FC<{task: BackgroundTaskSnapshot}> = ({
  task,
}) => {
  const sx = {flexShrink: 0};
  switch (task.status) {
    case 'failed':
      return <ErrorIcon fontSize="small" color="error" sx={sx} />;
    case 'degraded':
      return <WarningAmberIcon fontSize="small" color="warning" sx={sx} />;
    case 'paused':
      return <PauseIcon fontSize="small" color="action" sx={sx} />;
    case 'completed':
      return <CheckCircleIcon fontSize="small" color="success" sx={sx} />;
    case 'cancelled':
      return <BlockIcon fontSize="small" color="disabled" sx={sx} />;
    case 'queued':
      return <ScheduleIcon fontSize="small" color="action" sx={sx} />;
    case 'running':
      if (task.kind === 'continuous') return <RunningDot />;
  }
  return <CircularProgress size={16} aria-hidden sx={sx} />;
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
