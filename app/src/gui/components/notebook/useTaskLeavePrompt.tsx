// SPDX-License-Identifier: Apache-2.0
import {BackgroundTaskSnapshot, ScopeBoundaryDialog} from '@faims3/forms';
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
  const [tasks, setTasks] = useState<BackgroundTaskSnapshot[]>([]);
  const [saveFailed, setSaveFailed] = useState(false);

  const stay = () => {
    setTasks([]);
    blocker.reset?.();
  };

  const prompt = (
    <>
      <ScopeBoundaryDialog
        tasks={blocker.state === 'blocked' ? tasks : []}
        canKeepRunning={canKeepRunning}
        onStay={stay}
        onProceed={() => {
          setTasks([]);
          blocker.proceed?.();
        }}
        onSaveFailed={() => {
          setSaveFailed(true);
          stay();
        }}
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

  return {setTasks, prompt};
}
