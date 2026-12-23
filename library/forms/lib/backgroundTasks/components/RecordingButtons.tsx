// SPDX-License-Identifier: Apache-2.0
import PauseIcon from '@mui/icons-material/Pause';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import StopIcon from '@mui/icons-material/Stop';
import {Button, CircularProgress, SxProps, Theme} from '@mui/material';
import React from 'react';

/** Pause or resume, and stop, for a field that is recording. */
export const RecordingButtons: React.FC<{
  isPaused: boolean;
  isSaving: boolean;
  stopLabel: string;
  /** Given 'pause', 'resume' or 'stop', as `dispatchAction` expects */
  onAction: (actionId: string) => void | Promise<void>;
  /** Applied to each button */
  buttonSx?: SxProps<Theme>;
}> = ({isPaused, isSaving, stopLabel, onAction, buttonSx}) => (
  <>
    <Button
      variant="outlined"
      startIcon={isPaused ? <PlayArrowIcon /> : <PauseIcon />}
      disabled={isSaving}
      onClick={() => void onAction(isPaused ? 'resume' : 'pause')}
      sx={buttonSx}
    >
      {isPaused ? 'Resume' : 'Pause'}
    </Button>
    <Button
      variant="contained"
      color="error"
      startIcon={
        isSaving ? <CircularProgress size={16} color="inherit" /> : <StopIcon />
      }
      disabled={isSaving}
      onClick={() => void onAction('stop')}
      sx={buttonSx}
    >
      {isSaving ? 'Saving…' : stopLabel}
    </Button>
  </>
);
