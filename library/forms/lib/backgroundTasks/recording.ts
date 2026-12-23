// SPDX-License-Identifier: Apache-2.0
import type {BackgroundTaskConfig, TaskControlAction} from './types';

/**
 * How recording fields (audio, GPS track) behave as tasks: they carry on into
 * child records, and ask before the user goes anywhere else.
 */
export const RECORDING_TASK_OPTIONS = {
  kind: 'continuous',
  scope: 'lineage',
  onLeaveScope: 'confirm',
  allowPromoteToNotebook: true,
  conflictPolicy: 'reject',
  trayVisibility: 'always',
} as const satisfies Partial<BackgroundTaskConfig>;

/** Bar and drawer controls for a recording that is running or paused. */
export function recordingControls(
  isPaused: boolean,
  {canDiscard = false}: {canDiscard?: boolean} = {}
): TaskControlAction[] {
  const controls: TaskControlAction[] = [
    isPaused
      ? {id: 'resume', label: 'Resume', icon: 'resume', color: 'primary'}
      : {id: 'pause', label: 'Pause', icon: 'pause', color: 'inherit'},
    {id: 'stop', label: 'Stop & Save', icon: 'stop', color: 'error'},
  ];
  if (canDiscard) {
    controls.push({
      id: 'cancel',
      label: 'Discard',
      icon: 'cancel',
      color: 'inherit',
    });
  }
  return controls;
}
