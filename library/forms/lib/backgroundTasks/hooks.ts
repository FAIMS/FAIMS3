// SPDX-License-Identifier: Apache-2.0
import {useCallback, useEffect, useMemo, useSyncExternalStore} from 'react';
import {useBackgroundTaskStore} from './context';
import {
  BackgroundTaskConfig,
  BackgroundTaskScope,
  BackgroundTaskSnapshot,
  isActiveTaskStatus,
} from './types';

export interface BackgroundTaskFilter {
  recordId?: string;
  fieldId?: string;
  activeOnly?: boolean;
  scope?: BackgroundTaskScope;
}

/**
 * Subscribe to snapshots in the nearest `BackgroundTaskStore`.
 */
export function useBackgroundTasks(
  filter?: BackgroundTaskFilter
): BackgroundTaskSnapshot[] {
  const store = useBackgroundTaskStore();
  const allTasks = useSyncExternalStore(
    store.subscribe,
    store.getSnapshots,
    store.getSnapshots
  );

  return useMemo(() => {
    if (!filter) return allTasks;
    return allTasks.filter(task => {
      if (filter.recordId && task.recordId !== filter.recordId) return false;
      if (filter.fieldId && task.fieldId !== filter.fieldId) return false;
      if (filter.scope && task.scope !== filter.scope) return false;
      if (filter.activeOnly && !isActiveTaskStatus(task.status)) return false;
      return true;
    });
  }, [
    allTasks,
    filter?.recordId,
    filter?.fieldId,
    filter?.scope,
    filter?.activeOnly,
  ]);
}

/**
 * Subscribe to tasks owned by one `(recordId, fieldId)` and inform the store
 * while this field is mounted so `trayVisibility: 'when-detached'` knows when
 * the user is viewing the field vs another section or record.
 */
export function useFieldTasks<TMeta = unknown>(
  recordId: string | undefined,
  fieldId: string
): BackgroundTaskSnapshot<TMeta>[] {
  const store = useBackgroundTaskStore();

  useEffect(() => {
    if (!recordId) return;
    return store.registerFieldMount(recordId, fieldId);
  }, [store, recordId, fieldId]);

  const tasks = useBackgroundTasks(recordId ? {recordId, fieldId} : {fieldId});
  return tasks as BackgroundTaskSnapshot<TMeta>[];
}

/**
 * Subscribe to a single task by ID.
 */
export function useBackgroundTask<TMeta = unknown>(
  taskId: string | null | undefined
): BackgroundTaskSnapshot<TMeta> | undefined {
  const store = useBackgroundTaskStore();
  const allTasks = useSyncExternalStore(
    store.subscribe,
    store.getSnapshots,
    store.getSnapshots
  );
  return useMemo(() => {
    if (!taskId) return undefined;
    return allTasks.find(t => t.id === taskId) as
      | BackgroundTaskSnapshot<TMeta>
      | undefined;
  }, [allTasks, taskId]);
}

/**
 * Returns the active task currently holding `exclusiveKey` (if any), enabling
 * fields like `AudioRecorder` or `GPSTrack` to disable their Start button when
 * another field or record holds the microphone/GPS track lock.
 */
export function useExclusiveLockOwner(
  exclusiveKey: string
): BackgroundTaskSnapshot | undefined {
  const store = useBackgroundTaskStore();
  const allTasks = useSyncExternalStore(
    store.subscribe,
    store.getSnapshots,
    store.getSnapshots
  );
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
  recordId: string | undefined;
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
    await store.retryTask(failedTask.id);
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
