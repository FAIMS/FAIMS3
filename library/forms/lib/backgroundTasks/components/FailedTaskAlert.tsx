// SPDX-License-Identifier: Apache-2.0
import {Alert, Button, Stack} from '@mui/material';
import React from 'react';
import {BackgroundTaskSnapshot} from '../types';

/**
 * Shown in a field whose background task failed. The buttons sit under the
 * message, which would otherwise be squeezed into a narrow column on phones.
 */
export const FailedTaskAlert: React.FC<{
  task: BackgroundTaskSnapshot;
  /** Used if the task did not say what went wrong */
  fallbackMessage: string;
  onRetry: () => void;
  onDismiss: () => void;
}> = ({task, fallbackMessage, onRetry, onDismiss}) => (
  <Alert severity="error" sx={{mb: 1.5}}>
    {task.error ?? fallbackMessage}
    <Stack direction="row" sx={{mt: 1, gap: 1}}>
      <Button
        color="inherit"
        variant="outlined"
        size="small"
        sx={{minHeight: 36}}
        onClick={onRetry}
      >
        Retry
      </Button>
      <Button
        color="inherit"
        size="small"
        sx={{minHeight: 36}}
        onClick={onDismiss}
      >
        {task.hasUnsavedData ? 'Discard' : 'Dismiss'}
      </Button>
    </Stack>
  </Alert>
);
