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
import {
  TaskAlertAction,
  TaskAlertDisplay,
  TaskAlertSeverity,
  TaskAlertSnapshot,
} from '../types';

const SEVERITY_ICONS: Record<TaskAlertSeverity, React.ReactNode> = {
  info: <InfoOutlinedIcon color="info" />,
  success: <CheckCircleOutlineIcon color="success" />,
  warning: <WarningAmberIcon color="warning" />,
  error: <ErrorOutlineIcon color="error" />,
};

/** Props for `TaskAlertDialog`. */
export interface TaskAlertDialogProps extends Pick<
  TaskAlertSnapshot,
  'severity' | 'title' | 'message' | 'dismissible'
> {
  actions: Array<Omit<TaskAlertAction, 'taskAction' | 'onSelect'>>;
  /** Form and record to name under the title */
  source?: string;
  display?: Omit<TaskAlertDisplay, 'render'>;
  onAction: (actionId: string) => void;
  onDismiss?: () => void;
}

/**
 * The standard look of a background task alert. `TaskAlertHost` shows it for
 * alerts that tasks raise; fields can also use it directly to confirm an
 * action on what a task recorded.
 */
export const TaskAlertDialog: React.FC<TaskAlertDialogProps> = ({
  severity,
  title,
  message,
  actions,
  dismissible = false,
  source,
  display = {},
  onAction,
  onDismiss,
}) => {
  const id = useId();
  const icon =
    display.icon === undefined ? SEVERITY_ICONS[severity] : display.icon;

  return (
    <Dialog
      open
      role="alertdialog"
      onClose={dismissible ? onDismiss : undefined}
      maxWidth={display.maxWidth ?? 'xs'}
      fullWidth
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-message`}
    >
      <DialogTitle
        id={`${id}-title`}
        sx={{display: 'flex', alignItems: 'center', gap: 1}}
      >
        {icon}
        {title}
      </DialogTitle>
      <DialogContent id={`${id}-message`}>
        {source && !display.hideSource && (
          <Typography variant="caption" color="text.secondary" component="p">
            {source}
          </Typography>
        )}
        <Typography variant="body1" component="div">
          {message}
        </Typography>
      </DialogContent>
      <DialogActions
        disableSpacing
        sx={{px: 3, pb: 2, flexWrap: 'wrap', gap: 1}}
      >
        {actions.map(action => (
          <Button
            key={action.id}
            color={action.color ?? 'primary'}
            variant={action.variant ?? 'text'}
            onClick={() => onAction(action.id)}
          >
            {action.label}
          </Button>
        ))}
      </DialogActions>
    </Dialog>
  );
};
