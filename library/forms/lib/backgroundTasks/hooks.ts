// SPDX-License-Identifier: Apache-2.0
import {useCallback, useMemo, useSyncExternalStore} from 'react';
import {useBackgroundTaskStore} from './context';
import {
  BackgroundTaskConfig,
  BackgroundTaskSnapshot,
  isActiveTaskStatus,
  TaskAlertSnapshot,
} from './types';

/** Subscribe to every task in the nearest `BackgroundTaskStore`, newest first. */
export function useBackgroundTasks(): BackgroundTaskSnapshot[] {
  const store = useBackgroundTaskStore();
  return useSyncExternalStore(
    store.subscribe,
    store.getSnapshots,
    store.getSnapshots
  );
}

/** Subscribe to alerts waiting for a response, oldest first. */
export function useBackgroundTaskAlerts(): TaskAlertSnapshot[] {
  const store = useBackgroundTaskStore();
  return useSyncExternalStore(
    store.subscribe,
    store.getAlerts,
    store.getAlerts
  );
}

/** Subscribe to the tasks of one field. `TMeta` is trusted, not checked. */
export function useFieldTasks<TMeta = unknown>(
  recordId: string,
  fieldId: string
): BackgroundTaskSnapshot<TMeta>[] {
  const allTasks = useBackgroundTasks();
  return useMemo(
    () =>
      allTasks.filter(
        task => task.recordId === recordId && task.fieldId === fieldId
      ) as BackgroundTaskSnapshot<TMeta>[],
    [allTasks, recordId, fieldId]
  );
}

/**
 * Returns the active task currently holding `exclusiveKey` (if any), enabling
 * fields like `AudioRecorder` to disable their Start button when another field
 * or record holds the microphone.
 */
export function useExclusiveLockOwner(
  exclusiveKey: string
): BackgroundTaskSnapshot | undefined {
  const allTasks = useBackgroundTasks();
  return useMemo(
    () =>
      allTasks.find(
        t => t.exclusiveKey === exclusiveKey && isActiveTaskStatus(t.status)
      ),
    [allTasks, exclusiveKey]
  );
}

/**
 * Ergonomic hook for continuous interactive background processes (e.g. audio
 * recording, GPS track logging). Re-attaches automatically when the field
 * remounts after section swaps or child-form navigation.
 */
export function useBackgroundProcess<TMeta = unknown, TData = unknown>(params: {
  recordId: string;
  fieldId: string;
  exclusiveKey?: string;
}) {
  const store = useBackgroundTaskStore();
  const tasks = useFieldTasks<TMeta>(params.recordId, params.fieldId);
  const lockOwner = useExclusiveLockOwner(params.exclusiveKey ?? '');

  const activeTask = useMemo(
    () => tasks.find(t => isActiveTaskStatus(t.status)),
    [tasks]
  );

  const failedTask = useMemo(
    () => tasks.find(t => t.status === 'failed'),
    [tasks]
  );

  const isLockedByOther = Boolean(
    params.exclusiveKey &&
    lockOwner &&
    (!activeTask || lockOwner.id !== activeTask.id)
  );

  const start = useCallback(
    (config: BackgroundTaskConfig<TMeta, TData>) => {
      return store.registerTask(config);
    },
    [store]
  );

  const dispatchAction = useCallback(
    async (actionId: string) => {
      if (!activeTask) return;
      await store.dispatchAction(activeTask.id, actionId);
    },
    [store, activeTask]
  );

  const stop = useCallback(async () => {
    if (!activeTask) return;
    await store.stopTask(activeTask.id);
  }, [store, activeTask]);

  const cancel = useCallback(async () => {
    if (!activeTask) return;
    await store.cancelTask(activeTask.id);
  }, [store, activeTask]);

  const retry = useCallback(async () => {
    if (!failedTask) return;
    // Shows why with the task, if it cannot be retried now
    await store.dispatchAction(failedTask.id, 'retry');
  }, [store, failedTask]);

  const dismissFailed = useCallback(() => {
    if (!failedTask) return;
    store.dismissTask(failedTask.id);
  }, [store, failedTask]);

  return {
    store,
    tasks,
    activeTask,
    failedTask,
    lockOwner: params.exclusiveKey ? lockOwner : undefined,
    isLockedByOther,
    start,
    dispatchAction,
    stop,
    cancel,
    retry,
    dismissFailed,
  };
}
