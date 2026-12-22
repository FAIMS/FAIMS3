// SPDX-License-Identifier: Apache-2.0
import {
  BackgroundTaskSnapshot,
  ScopeBoundaryDialog,
  useBackgroundTaskStore,
} from '@faims3/forms';
import {Alert, Snackbar} from '@mui/material';
import React, {useEffect, useState} from 'react';
import {matchPath, useBlocker, useLocation} from 'react-router-dom';
import {
  EDIT_RECORD_ROUTE_PATH,
  isWithinNotebook,
  NOTEBOOK_ROUTE_PATH,
} from '../../../constants/routes';
import {useNotebookRoute} from '../../../context/notebookRoute';

const LeaveGuard: React.FC = () => {
  const {notebook} = useNotebookRoute();
  const store = useBackgroundTaskStore();
  const [tasks, setTasks] = useState<BackgroundTaskSnapshot[]>([]);
  const [busy, setBusy] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);

  const blocker = useBlocker(
    ({nextLocation}) =>
      !isWithinNotebook(nextLocation.pathname, notebook) &&
      store.evaluateScopeBoundary({leavingNotebook: true}).crossingTasks
        .length > 0
  );

  // Hold the list from when navigation was blocked, so it does not empty out
  // while the tasks are stopping.
  useEffect(() => {
    setTasks(
      blocker.state === 'blocked'
        ? store.evaluateScopeBoundary({leavingNotebook: true}).crossingTasks
        : []
    );
  }, [blocker.state, store]);

  const saveAndLeave = async (toSave: BackgroundTaskSnapshot[]) => {
    setBusy(true);
    try {
      await store.stopAndCommitTaskIds(toSave.map(t => t.id));
      blocker.proceed?.();
    } catch {
      setSaveFailed(true);
      blocker.reset?.();
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <ScopeBoundaryDialog
        open={blocker.state === 'blocked' && tasks.length > 0}
        tasks={tasks}
        busy={busy}
        onStay={() => blocker.reset?.()}
        onStopAndContinue={() => saveAndLeave(tasks)}
        onDiscardAndContinue={() =>
          saveAndLeave(tasks.filter(t => t.status !== 'failed'))
        }
      />
      <Snackbar
        open={saveFailed}
        autoHideDuration={6000}
        onClose={() => setSaveFailed(false)}
        anchorOrigin={{vertical: 'bottom', horizontal: 'center'}}
      >
        <Alert severity="error" onClose={() => setSaveFailed(false)}>
          A background task could not be saved, so you have not left the page.
        </Alert>
      </Snackbar>
    </>
  );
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
