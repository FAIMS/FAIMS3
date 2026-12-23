// SPDX-License-Identifier: Apache-2.0
import {useBackgroundTaskStore} from '@faims3/forms';
import React, {useEffect} from 'react';
import {matchPath, useBlocker, useLocation} from 'react-router-dom';
import {
  EDIT_RECORD_ROUTE_PATH,
  isWithinNotebook,
  NOTEBOOK_ROUTE_PATH,
} from '../../../constants/routes';
import {useNotebookRoute} from '../../../context/notebookRoute';
import {selectProjectById} from '../../../context/slices/projectSlice';
import {useAppSelector} from '../../../context/store';
import {useTaskLeavePrompt} from './useTaskLeavePrompt';

/** The blocker and prompt, kept apart so `NotebookLeaveGuard` can unmount them. */
const LeaveGuard: React.FC = () => {
  const {notebook} = useNotebookRoute();
  const store = useBackgroundTaskStore();
  const hasProject = useAppSelector(state =>
    Boolean(selectProjectById(state, notebook.projectId))
  );

  const blocker = useBlocker(
    ({nextLocation}) =>
      !isWithinNotebook(nextLocation.pathname, notebook) &&
      store.evaluateScopeBoundary({leavingNotebook: true}).crossingTasks
        .length > 0
  );
  // Tasks cannot outlive the notebook, so keeping them running is not offered
  const {setTasks, prompt} = useTaskLeavePrompt(blocker);

  // Hold the list from when navigation was blocked, so it does not empty out
  // while the tasks are stopping.
  useEffect(() => {
    // The notebook was removed and its local database closed, so there is
    // nowhere left to save to and nothing to ask.
    if (blocker.state === 'blocked' && !hasProject) {
      blocker.proceed();
      return;
    }
    setTasks(
      blocker.state === 'blocked'
        ? store.evaluateScopeBoundary({leavingNotebook: true}).crossingTasks
        : []
    );
  }, [blocker, hasProject, setTasks, store]);

  return prompt;
};

/**
 * Asks before leaving the notebook while background tasks are active or hold
 * data that failed to save, since leaving disposes the task store.
 *
 * Not mounted on the record edit page, which has its own blocker: React Router
 * only honours one blocker at a time.
 */
export const NotebookLeaveGuard: React.FC = () => {
  const {pathname} = useLocation();
  const onEditRecordPage = matchPath(
    `${NOTEBOOK_ROUTE_PATH}/${EDIT_RECORD_ROUTE_PATH}`,
    pathname
  );
  return onEditRecordPage ? null : <LeaveGuard />;
};
