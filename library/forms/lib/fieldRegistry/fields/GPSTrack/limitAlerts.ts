// SPDX-License-Identifier: Apache-2.0
import {TaskAlertConfig} from '../../../backgroundTasks';
import {formatDuration} from './trackUtils';

/** Shared, so that reaching the limit replaces a warning still on screen. */
const LIMIT_ALERT_KEY = 'point-limit';

/** Warns that a track will soon stop recording. */
export function limitWarningAlert({
  label,
  pointCount,
  maxPoints,
  refreshRateSeconds,
}: {
  label: string;
  pointCount: number;
  maxPoints: number;
  refreshRateSeconds: number;
}): TaskAlertConfig {
  // Points can come more slowly than the refresh rate, but not faster
  const timeLeft = formatDuration(
    (maxPoints - pointCount) * refreshRateSeconds
  );
  return {
    key: LIMIT_ALERT_KEY,
    severity: 'warning',
    title: 'GPS track almost full',
    message:
      `“${label}” has ${pointCount.toLocaleString()} of ${maxPoints.toLocaleString()} points. ` +
      `In ${timeLeft} or more, recording will stop and the track will be saved. ` +
      'Anywhere you go after that will not be recorded.',
    actions: [
      {id: 'stop', label: 'Stop & save now', taskAction: 'stop'},
      {id: 'keep', label: 'Keep recording', variant: 'contained'},
    ],
  };
}

/** Says that a track stopped at its limit, and whether it was saved. */
export function limitReachedAlert({
  label,
  maxPoints,
  saved,
}: {
  label: string;
  maxPoints: number;
  saved: boolean;
}): TaskAlertConfig {
  const reached = `“${label}” reached its limit of ${maxPoints.toLocaleString()} points. You are no longer being tracked.`;
  if (!saved) {
    return {
      key: LIMIT_ALERT_KEY,
      severity: 'error',
      title: 'GPS recording stopped, not fully saved',
      message: `${reached} The latest points could not be saved, and will be lost if you leave the notebook or close the app.`,
      actions: [
        {id: 'later', label: 'Not now'},
        {
          id: 'retry',
          label: 'Try saving again',
          variant: 'contained',
          taskAction: 'retry',
        },
      ],
      outlivesTask: true,
    };
  }
  return {
    key: LIMIT_ALERT_KEY,
    severity: 'warning',
    title: 'GPS recording stopped',
    message: `${reached} The track is saved. To record another one in this field, you must remove this one first.`,
    outlivesTask: true,
  };
}
