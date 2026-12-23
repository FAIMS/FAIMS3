// SPDX-License-Identifier: Apache-2.0
import CancelIcon from '@mui/icons-material/Cancel';
import PauseIcon from '@mui/icons-material/Pause';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import RefreshIcon from '@mui/icons-material/Refresh';
import StopIcon from '@mui/icons-material/Stop';
import {TaskControlAction} from '../types';

/** Icon for a task control, shared by the bar and the drawer. */
export function renderTaskControlIcon(icon?: TaskControlAction['icon']) {
  switch (icon) {
    case 'pause':
      return <PauseIcon fontSize="small" />;
    case 'resume':
      return <PlayArrowIcon fontSize="small" />;
    case 'stop':
      return <StopIcon fontSize="small" />;
    case 'cancel':
      return <CancelIcon fontSize="small" />;
    case 'retry':
      return <RefreshIcon fontSize="small" />;
    default:
      return null;
  }
}
