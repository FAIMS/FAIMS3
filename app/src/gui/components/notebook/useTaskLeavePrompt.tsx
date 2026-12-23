// SPDX-License-Identifier: Apache-2.0
import {
  BackgroundTaskSnapshot,
  ScopeBoundaryDialog,
  useBackgroundTaskStore,
} from '@faims3/forms';
import {Alert, Snackbar} from '@mui/material';
import React, {useState} from 'react';
import {Blocker} from 'react-router-dom';

/**
 * Asks what to do with background tasks that a blocked navigation would end,
 * then carries on with it or stays. The caller owns the blocker, and calls
 * `setTasks` with the tasks to ask about.
 *
 * Render `prompt` wherever the blocker applies: without it, a blocked
 * navigation has no way forward.
 */
export function useTaskLeavePrompt(
  blocker: Blocker,
  {canKeepRunning = false}: {canKeepRunning?: boolean} = {}
) {
  const store = useBackgroundTaskStore();
  const [tasks, setTasks] = useState<BackgroundTaskSnapshot[]>([]);
  const [busy, setBusy] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);

  const stay = () => {
    setTasks([]);
    blocker.reset?.();
  };

  const proceed = () => {
    setTasks([]);
    blocker.proceed?.();
  };

  /** Save the given tasks, then carry on with the blocked navigation. */
  const saveAndProceed = async (toSave: BackgroundTaskSnapshot[]) => {
    setBusy(true);
    try {
      await store.stopAndCommitTaskIds(toSave.map(t => t.id));
      proceed();
    } catch {
      setSaveFailed(true);
      stay();
    } finally {
      setBusy(false);
    }
  };

  const prompt = (
    <>
      <ScopeBoundaryDialog
        open={blocker.state === 'blocked' && tasks.length > 0}
        tasks={tasks}
        busy={busy}
        onStay={stay}
        onStopAndContinue={() => saveAndProceed(tasks)}
        onDiscardAndContinue={() =>
          saveAndProceed(tasks.filter(t => t.status !== 'failed'))
        }
        onKeepRunning={
          canKeepRunning
            ? () => {
                for (const task of tasks) {
                  store.promoteTaskScope(task.id, 'notebook');
                }
                proceed();
              }
            : undefined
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

  return {
    setTasks,
    /** Shows the message that a task could not be saved */
    showSaveFailed: () => setSaveFailed(true),
    prompt,
  };
}
