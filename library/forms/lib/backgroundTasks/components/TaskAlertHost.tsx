// SPDX-License-Identifier: Apache-2.0
import CheckCircleOutlineIcon from '@mui/icons-material/CheckCircleOutlined';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutlined';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Typography,
} from '@mui/material';
import React, {useId} from 'react';
import {useBackgroundTaskStore} from '../context';
import {useBackgroundTaskAlerts} from '../hooks';
import {TaskAlertSeverity} from '../types';

const SEVERITY_ICONS: Record<TaskAlertSeverity, React.ReactNode> = {
  info: <InfoOutlinedIcon color="info" />,
  success: <CheckCircleOutlineIcon color="success" />,
  warning: <WarningAmberIcon color="warning" />,
  error: <ErrorOutlineIcon color="error" />,
};

/**
 * Shows alerts raised by background tasks, one at a time and oldest first.
 * Mount one inside `BackgroundTaskProvider`, above the routes that tasks
 * outlive, so that alerts appear wherever the user is.
 */
export const TaskAlertHost: React.FC = () => {
  const store = useBackgroundTaskStore();
  const [alert] = useBackgroundTaskAlerts();
  const id = useId();
  if (!alert) return null;

  // No `onClose`, so that an alert about lost tracking can't be tapped away
  return (
    <Dialog
      key={alert.id}
      open
      role="alertdialog"
      maxWidth="xs"
      fullWidth
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-message`}
    >
      <DialogTitle
        id={`${id}-title`}
        sx={{display: 'flex', alignItems: 'center', gap: 1}}
      >
        {SEVERITY_ICONS[alert.severity]}
        {alert.title}
      </DialogTitle>
      <DialogContent id={`${id}-message`}>
        <Typography variant="caption" color="text.secondary" component="p">
          {alert.source}
        </Typography>
        <Typography variant="body1" component="div">
          {alert.message}
        </Typography>
      </DialogContent>
      <DialogActions
        disableSpacing
        sx={{px: 3, pb: 2, flexWrap: 'wrap', gap: 1}}
      >
        {alert.actions.map(action => (
          <Button
            key={action.id}
            color={action.color ?? 'primary'}
            variant={action.variant ?? 'text'}
            onClick={() => void store.respondToAlert(alert.id, action.id)}
          >
            {action.label}
          </Button>
        ))}
      </DialogActions>
    </Dialog>
  );
};
