// SPDX-License-Identifier: Apache-2.0
import type {TaskControlAction} from './types';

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
