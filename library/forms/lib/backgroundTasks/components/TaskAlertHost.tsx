// SPDX-License-Identifier: Apache-2.0
import React from 'react';
import {useBackgroundTaskStore} from '../context';
import {useBackgroundTaskAlerts} from '../hooks';
import {TaskAlertDialog} from './TaskAlertDialog';

/**
 * Shows alerts raised by background tasks, one at a time and oldest first.
 * Mount one inside `BackgroundTaskProvider`, above the routes that tasks
 * outlive, so that alerts appear wherever the user is.
 */
export const TaskAlertHost: React.FC = () => {
  const store = useBackgroundTaskStore();
  const [alert] = useBackgroundTaskAlerts();
  if (!alert) return null;

  const onAction = (actionId: string) => {
    void store.respondToAlert(alert.id, actionId);
  };
  const onDismiss = () => store.dismissAlert(alert.id);

  if (alert.display?.render) {
    return (
      <React.Fragment key={alert.id}>
        {alert.display.render({alert, onAction, onDismiss})}
      </React.Fragment>
    );
  }
  return (
    <TaskAlertDialog
      key={alert.id}
      severity={alert.severity}
      title={alert.title}
      message={alert.message}
      actions={alert.actions}
      dismissible={alert.dismissible}
      source={alert.source}
      display={alert.display}
      onAction={onAction}
      onDismiss={onDismiss}
    />
  );
};
