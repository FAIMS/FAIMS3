// SPDX-License-Identifier: Apache-2.0
import {logError, logWarn} from '../logging';
import {RecordWriter} from './recordWriter';
import {describeTaskRecord} from './taskOrigin';
import {
  BackgroundAppEvent,
  BackgroundTaskConfig,
  BackgroundTaskScope,
  BackgroundTaskServices,
  BackgroundTaskSnapshot,
  BackgroundTaskStatus,
  DetachedRecordLease,
  FormSessionHandle,
  isActiveTaskStatus,
  NavigateToFieldTarget,
  TaskAlertConfig,
  TaskAlertSnapshot,
  TaskControlAction,
  TaskDestination,
  TaskRunContext,
} from './types';

interface InternalTask<TMeta = unknown, TData = unknown> {
  id: string;
  config: BackgroundTaskConfig<TMeta, TData>;
  scope: BackgroundTaskScope;
  status: BackgroundTaskStatus;
  progress?: string;
  meta: TMeta;
  controls: TaskControlAction[];
  error?: string;
  problem?: string;
  createdAt: number;
  abortController: AbortController;
  actionListeners: Set<(actionId: string) => void | Promise<void>>;
  appEventListeners: Map<BackgroundAppEvent, Set<() => void | Promise<void>>>;
  completionPromise: Promise<void>;
  resolveCompletion: () => void;
  hasUnsavedData: boolean;
}

/** Options for a `BackgroundTaskStore`; `services` are needed to save with no form open. */
export interface BackgroundTaskStoreOptions {
  services?: BackgroundTaskServices;
  onNavigateToField?: (target: NavigateToFieldTarget) => void;
}

/** How long a task stays listed once it is saved or discarded. */
export const FINISHED_TASK_LINGER_MS = 5_000;

let alertIdCounter = 0;
let taskIdCounter = 0;
function nextTaskId(): string {
  taskIdCounter += 1;
  return `bgtask-${Date.now()}-${taskIdCounter}`;
}

/** A promise for a task's end, and the function that settles it. */
function createCompletion(): Pick<
  InternalTask,
  'completionPromise' | 'resolveCompletion'
> {
  let resolveCompletion!: () => void;
  const completionPromise = new Promise<void>(resolve => {
    resolveCompletion = resolve;
  });
  return {completionPromise, resolveCompletion};
}

/**
 * External observable store managing form background tasks across section
 * swaps and child-form navigation. Saving is left to its `RecordWriter`.
 */
export class BackgroundTaskStore {
  private services?: BackgroundTaskServices;
  private onNavigateToField?: (target: NavigateToFieldTarget) => void;

  private readonly tasks = new Map<string, InternalTask<any, any>>();
  /** Latest known HRID of each record, by record ID. See `setRecordLabel`. */
  private readonly recordLabels = new Map<string, string>();
  /** When each record's first task began, by record ID */
  private readonly recordFirstTaskAt = new Map<string, number>();
  private readonly listeners = new Set<() => void>();

  private cachedSnapshots: BackgroundTaskSnapshot[] = [];
  private snapshotDirty = true;

  /** Alerts waiting for an answer, oldest first */
  private alerts: TaskAlertSnapshot[] = [];

  private readonly writer = new RecordWriter({
    getServices: () => this.services,
    needsLease: recordId => this.mayStillSaveTo(recordId),
    onRecordLabel: (recordId, label) => this.setRecordLabel(recordId, label),
    onChange: () => this.emitChange(),
  });

  constructor(options: BackgroundTaskStoreOptions = {}) {
    this.updateOptions(options);
  }

  /** Updates the given options. Leaving one undefined keeps its current value. */
  updateOptions({
    services,
    onNavigateToField,
  }: BackgroundTaskStoreOptions): void {
    if (services !== undefined) this.services = services;
    if (onNavigateToField !== undefined) {
      this.onNavigateToField = onNavigateToField;
    }
  }

  // ---------------------------------------------------------------------------
  // Observable subscription (for React useSyncExternalStore)
  // ---------------------------------------------------------------------------

  /** Calls `listener` on every change to a task or alert. Returns an unsubscribe. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** All tasks, newest first. The same array is returned until something changes. */
  getSnapshots = (): BackgroundTaskSnapshot[] => {
    if (!this.snapshotDirty) {
      return this.cachedSnapshots;
    }
    const list: BackgroundTaskSnapshot[] = [];
    for (const task of this.tasks.values()) {
      list.push(this.toSnapshot(task));
    }
    // Newest first for deterministic UI ordering
    list.sort((a, b) => b.createdAt - a.createdAt);
    this.cachedSnapshots = list;
    this.snapshotDirty = false;
    return list;
  };

  /** One task's current state. `TMeta` is trusted, not checked. */
  getTaskSnapshot<TMeta = unknown>(
    taskId: string
  ): BackgroundTaskSnapshot<TMeta> | undefined {
    const task = this.tasks.get(taskId);
    if (!task) return undefined;
    return this.toSnapshot(task) as BackgroundTaskSnapshot<TMeta>;
  }

  private toSnapshot(task: InternalTask<any, any>): BackgroundTaskSnapshot {
    const {config} = task;
    return {
      id: task.id,
      recordId: config.recordId,
      formId: config.formId,
      fieldId: config.fieldId,
      label: config.label,
      typeBadge: config.typeBadge,
      formLabel: config.formLabel,
      recordLabel: this.recordLabels.get(config.recordId) ?? config.recordLabel,
      fieldLabel: config.fieldLabel,
      scope: task.scope,
      exclusiveKey: config.exclusiveKey,
      status: task.status,
      progress: task.progress,
      meta: task.meta,
      controls: task.controls,
      error: task.error,
      problem: task.problem,
      createdAt: task.createdAt,
      recordFirstTaskAt: this.recordFirstTaskAt.get(config.recordId),
      hasUnsavedData: task.hasUnsavedData,
      isRecordAttached: this.writer.getSession(config.recordId) !== undefined,
    };
  }

  private emitChange(): void {
    this.snapshotDirty = true;
    for (const listener of this.listeners) {
      listener();
    }
  }

  // ---------------------------------------------------------------------------
  // Alerts
  // ---------------------------------------------------------------------------

  /** Alerts waiting for an answer, oldest first. */
  getAlerts = (): TaskAlertSnapshot[] => this.alerts;

  private setAlerts(alerts: TaskAlertSnapshot[]): void {
    this.alerts = alerts;
    this.emitChange();
  }

  private raiseAlert(
    task: InternalTask<any, any>,
    config: TaskAlertConfig
  ): void {
    // The task has gone, or has finished and would have closed this alert
    if (
      this.tasks.get(task.id) !== task ||
      task.status === 'cancelled' ||
      (!isActiveTaskStatus(task.status) && !config.outlivesTask)
    ) {
      return;
    }
    alertIdCounter += 1;
    const alert: TaskAlertSnapshot = {
      ...config,
      id: `bgalert-${alertIdCounter}`,
      taskId: task.id,
      source: describeTaskRecord(this.toSnapshot(task)),
      actions: config.actions?.length
        ? config.actions
        : [{id: 'ok', label: 'OK', variant: 'contained'}],
    };
    const isReplaced = (other: TaskAlertSnapshot) =>
      config.key !== undefined &&
      other.taskId === task.id &&
      other.key === config.key;
    this.setAlerts([...this.alerts.filter(a => !isReplaced(a)), alert]);
  }

  private closeAlerts(matches: (alert: TaskAlertSnapshot) => boolean): void {
    const remaining = this.alerts.filter(alert => !matches(alert));
    if (remaining.length < this.alerts.length) this.setAlerts(remaining);
  }

  /** Answers an alert with one of its actions, closing it. */
  async respondToAlert(alertId: string, actionId: string): Promise<void> {
    const alert = this.alerts.find(a => a.id === alertId);
    const action = alert?.actions.find(a => a.id === actionId);
    // Already answered or closed, such as by a double tap
    if (!alert || !action) return;
    this.closeAlerts(a => a === alert);
    if (action.taskAction) {
      await this.dispatchAction(alert.taskId, action.taskAction);
    }
  }

  // ---------------------------------------------------------------------------
  // Record names
  // ---------------------------------------------------------------------------

  /**
   * Keeps the name shown for a record's tasks up to date. The one a task starts
   * with is often still the raw record ID, as the user has yet to fill in the
   * fields that make up the HRID. Kept even with no task running, for the next
   * one to use.
   */
  setRecordLabel(recordId: string, recordLabel: string | undefined): void {
    if (!recordLabel || this.recordLabels.get(recordId) === recordLabel) return;
    this.recordLabels.set(recordId, recordLabel);
    this.emitChange();
  }

  // ---------------------------------------------------------------------------
  // Saving. See the methods of the same names on `RecordWriter`.
  // ---------------------------------------------------------------------------

  prepareForAttach(recordId: string): Promise<DetachedRecordLease | undefined> {
    return this.writer.prepareForAttach(recordId);
  }

  cancelPrepareForAttach(recordId: string): void {
    this.writer.cancelPrepareForAttach(recordId);
  }

  registerFormSession(session: FormSessionHandle): () => void {
    return this.writer.registerSession(session);
  }

  getCurrentLease(recordId: string): Promise<DetachedRecordLease | undefined> {
    return this.writer.getCurrentLease(recordId);
  }

  runExclusiveForRecord<T>(recordId: string, fn: () => Promise<T>): Promise<T> {
    return this.writer.runExclusive(recordId, fn);
  }

  /**
   * Whether a task may yet save to this record: an active one, or a failed one
   * if it is retried. A retry without the record's lease would add a revision,
   * which a record still open in 'new' mode cannot be saved on.
   */
  private mayStillSaveTo(recordId: string): boolean {
    for (const task of this.tasks.values()) {
      if (
        task.config.recordId === recordId &&
        (isActiveTaskStatus(task.status) ||
          (task.status === 'failed' && task.hasUnsavedData))
      ) {
        return true;
      }
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // Task Registration & Execution
  // ---------------------------------------------------------------------------

  /** The active task that matches, if any. */
  private findActiveTask(
    matches: (task: InternalTask<any, any>) => boolean
  ): InternalTask<any, any> | undefined {
    for (const task of this.tasks.values()) {
      if (isActiveTaskStatus(task.status) && matches(task)) return task;
    }
    return undefined;
  }

  /**
   * Starts a task and returns its ID. If an active task has the same `dedupeKey`,
   * returns that task's ID and starts nothing.
   *
   * @throws if another active task holds `exclusiveKey`.
   */
  registerTask<TMeta = unknown, TData = unknown>(
    config: BackgroundTaskConfig<TMeta, TData>
  ): string {
    const {dedupeKey, exclusiveKey} = config;
    const duplicate =
      dedupeKey && this.findActiveTask(t => t.config.dedupeKey === dedupeKey);
    if (duplicate) return duplicate.id;

    const owner =
      exclusiveKey &&
      this.findActiveTask(t => t.config.exclusiveKey === exclusiveKey);
    if (owner) {
      throw new Error(
        `Another task ("${owner.config.label}") is already using "${exclusiveKey}".`
      );
    }

    const task: InternalTask<TMeta, TData> = {
      id: nextTaskId(),
      config,
      scope: config.scope,
      status: 'running',
      meta: config.initialMeta,
      controls: config.controls ? [...config.controls] : [],
      createdAt: Date.now(),
      abortController: new AbortController(),
      actionListeners: new Set(),
      appEventListeners: new Map(),
      ...createCompletion(),
      hasUnsavedData: false,
    };

    this.tasks.set(task.id, task);
    if (!this.recordFirstTaskAt.has(config.recordId)) {
      this.recordFirstTaskAt.set(config.recordId, task.createdAt);
    }

    this.emitChange();
    void this.executeTask(task);
    return task.id;
  }

  private createRunContext<TMeta, TData>(
    task: InternalTask<TMeta, TData>
  ): TaskRunContext<TMeta, TData> {
    return {
      signal: task.abortController.signal,
      field: this.writer.createFieldAdapter<TData>(
        task.config.recordId,
        task.config.fieldId
      ),
      reportProgress: label => {
        task.progress = label;
        this.emitChange();
      },
      updateMeta: updater => {
        task.meta = updater(task.meta);
        this.emitChange();
      },
      setStatus: status => {
        // A pause can finish after a stop, and must not revive the task
        if (!isActiveTaskStatus(task.status) || task.status === 'completing') {
          return;
        }
        if (status === 'completing') {
          this.beginCompleting(task);
          return;
        }
        task.status = status;
        this.emitChange();
      },
      setProblem: problem => {
        task.problem = problem ?? undefined;
        this.emitChange();
      },
      setControls: controls => {
        task.controls = [...controls];
        this.emitChange();
      },
      setHasUnsavedData: hasUnsavedData => {
        task.hasUnsavedData = hasUnsavedData;
        this.emitChange();
      },
      alert: config => this.raiseAlert(task, config),
      stop: () => this.stopTask(task.id),
      onAction: handler => {
        task.actionListeners.add(handler);
        return () => {
          task.actionListeners.delete(handler);
        };
      },
      onAppEvent: (event, handler) => {
        const handlers = task.appEventListeners.get(event) ?? new Set();
        task.appEventListeners.set(event, handlers);
        handlers.add(handler);
        return () => {
          handlers.delete(handler);
        };
      },
    };
  }

  private async executeTask<TMeta, TData>(
    task: InternalTask<TMeta, TData>
  ): Promise<void> {
    const {signal} = task.abortController;
    try {
      await task.config.run(this.createRunContext(task));
      // `cancelTask` finishes a cancelled task, however its work ends
      if (!signal.aborted) this.finalizeTask(task, 'completed');
    } catch (err) {
      if (signal.aborted) return;
      logError(new Error(`[BackgroundTaskStore] Task ${task.id} failed`), {
        taskId: task.id,
        label: task.config.label,
        error: err,
      });
      task.error =
        err instanceof Error ? err.message : 'Background task failed.';
      this.finalizeTask(task, 'failed');
    }
  }

  /** Marks that a task has only its final save left to do. */
  private beginCompleting(task: InternalTask<any, any>): void {
    task.status = 'completing';
    // All about the work that is ending. The task can still report on its
    // final save.
    task.progress = undefined;
    task.problem = undefined;
    task.controls = [];
    this.emitChange();
  }

  private finalizeTask(
    task: InternalTask<any, any>,
    status: 'completed' | 'failed' | 'cancelled'
  ): void {
    task.status = status;
    if (status !== 'failed') task.hasUnsavedData = false;
    // What it was last doing, such as "Saving…", is no longer true
    task.progress = undefined;
    task.problem = undefined;
    task.controls =
      status === 'failed'
        ? [{id: 'retry', label: 'Retry', icon: 'retry', color: 'primary'}]
        : [];

    this.writer.releaseLeaseIfUnused(task.config.recordId);
    this.closeAlerts(
      alert =>
        alert.taskId === task.id &&
        (status === 'cancelled' || !alert.outlivesTask)
    );

    task.resolveCompletion();
    this.emitChange();

    // A failed task stays until the user retries or dismisses it. Unlike
    // dismissing, this leaves open any alerts that outlive the task.
    if (status !== 'failed') {
      setTimeout(() => {
        if (this.tasks.delete(task.id)) this.emitChange();
      }, FINISHED_TASK_LINGER_MS);
    }
  }

  // ---------------------------------------------------------------------------
  // Task Actions & Controls
  // ---------------------------------------------------------------------------

  /** Passes an action to the task's own handlers. Failures are logged, not thrown. */
  private async notifyActionListeners(
    task: InternalTask<any, any>,
    actionId: string
  ): Promise<void> {
    for (const listener of Array.from(task.actionListeners)) {
      try {
        await listener(actionId);
      } catch (err) {
        logError(
          new Error(`[BackgroundTaskStore] Action "${actionId}" failed`),
          {taskId: task.id, error: err}
        );
      }
    }
  }

  /**
   * Runs a control's action. Retry, stop and cancel are handled here, and others
   * go to the task's own handlers. Failures are recorded or logged, not thrown.
   */
  async dispatchAction(taskId: string, actionId: string): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task) return;

    if (actionId === 'retry' && task.status === 'failed') {
      try {
        this.retryTask(taskId);
      } catch (err) {
        // Shown with the task, which is still failed and can be retried later
        task.error = err instanceof Error ? err.message : 'Could not retry.';
        this.emitChange();
      }
    } else if (actionId === 'stop') {
      await this.stopTask(taskId);
    } else if (actionId === 'cancel') {
      await this.cancelTask(taskId);
    } else {
      await this.notifyActionListeners(task, actionId);
    }
  }

  /**
   * Stops an active task and waits for its final save. Resolves even if that save
   * fails, so check the task's status, or use `stopAndCommitTaskIds`.
   */
  async stopTask(taskId: string): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task || !isActiveTaskStatus(task.status)) return;
    this.beginCompleting(task);
    await this.notifyActionListeners(task, 'stop');
    await task.completionPromise;
  }

  /**
   * Ends an active task without saving what it has not yet stored. A finished
   * task is dismissed instead.
   */
  async cancelTask(taskId: string): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task) return;

    if (!isActiveTaskStatus(task.status)) {
      this.dismissTask(taskId);
      return;
    }

    task.abortController.abort();
    await this.notifyActionListeners(task, 'cancel');
    this.finalizeTask(task, 'cancelled');
  }

  /**
   * Runs a failed task again.
   *
   * @throws if another active task holds its `exclusiveKey`.
   */
  retryTask(taskId: string): void {
    const task = this.tasks.get(taskId);
    if (!task || task.status !== 'failed') return;

    const {exclusiveKey, controls} = task.config;
    const owner =
      exclusiveKey &&
      this.findActiveTask(t => t.config.exclusiveKey === exclusiveKey);
    if (owner) {
      throw new Error(`Stop "${owner.config.label}" first, then retry.`);
    }

    // What they say about the failure no longer holds
    this.closeAlerts(alert => alert.taskId === task.id);

    Object.assign(task, createCompletion());
    task.abortController = new AbortController();
    task.actionListeners.clear();
    task.appEventListeners.clear();
    task.error = undefined;
    task.status = 'running';
    task.controls = controls ? [...controls] : [];
    this.emitChange();

    void this.executeTask(task);
  }

  /** Lets an active task run on wherever the user goes in the notebook. */
  keepRunningInNotebook(taskId: string): void {
    const task = this.tasks.get(taskId);
    if (!task || !isActiveTaskStatus(task.status)) return;
    task.scope = 'notebook';
    this.emitChange();
  }

  /** Removes a finished task, dropping any data it failed to save. */
  dismissTask(taskId: string): void {
    const task = this.tasks.get(taskId);
    if (!task || isActiveTaskStatus(task.status)) return;
    this.closeAlerts(alert => alert.taskId === taskId);
    this.tasks.delete(taskId);
    this.writer.releaseLeaseIfUnused(task.config.recordId);
    this.emitChange();
  }

  /**
   * Stops the given tasks and waits for their final save. Failed tasks that
   * still hold unsaved data are retried; other finished tasks are ignored.
   *
   * @throws if any of them fails to save, so callers do not navigate away from
   * unsaved data.
   */
  async stopAndCommitTaskIds(taskIds: string[]): Promise<void> {
    const tasks = taskIds.flatMap(id => this.tasks.get(id) ?? []);
    const active = tasks.filter(task => isActiveTaskStatus(task.status));
    const unsaved = tasks.filter(
      task => task.status === 'failed' && task.hasUnsavedData
    );
    await Promise.all(active.map(task => this.stopTask(task.id)));
    // One at a time, after the active tasks: a retry needs its exclusive lock
    for (const task of unsaved) {
      this.retryTask(task.id);
      await task.completionPromise;
    }
    const failed = [...active, ...unsaved].find(
      task => task.status === 'failed'
    );
    if (failed) {
      throw new Error(
        failed.error ?? `"${failed.config.label}" failed to save.`
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Navigation
  // ---------------------------------------------------------------------------

  /**
   * Finds the tasks that the user must be asked about before going somewhere.
   * Leaving the notebook also counts failed tasks with unsaved data. They can be
   * retried anywhere inside it, but are lost with the store.
   */
  findCrossedTasks({
    nextRecordId,
    nextLineageRecordIds = [],
    leavingNotebook = false,
  }: TaskDestination): BackgroundTaskSnapshot[] {
    const staysInLineage = (recordId: string) =>
      recordId === nextRecordId || nextLineageRecordIds.includes(recordId);

    return Array.from(this.tasks.values())
      .filter(task => {
        if (!isActiveTaskStatus(task.status)) {
          return (
            leavingNotebook && task.status === 'failed' && task.hasUnsavedData
          );
        }
        return (
          leavingNotebook ||
          (task.scope === 'lineage' && !staysInLineage(task.config.recordId))
        );
      })
      .map(task => this.toSnapshot(task));
  }

  /**
   * Shows a task's field: within its form if that is open, or else by asking the
   * app to open it.
   */
  navigateToTaskField(taskId: string): void {
    const task = this.tasks.get(taskId);
    if (!task) return;
    const {recordId, formId, fieldId} = task.config;

    const session = this.writer.getSession(recordId);
    if (session?.navigateToField) {
      session.navigateToField(fieldId);
      return;
    }
    this.onNavigateToField?.({recordId, formId, fieldId});
  }

  // ---------------------------------------------------------------------------
  // App / Lifecycle Events
  // ---------------------------------------------------------------------------

  /** Tells every active task about an app event, and waits for their handlers. */
  async emitAppEvent(event: BackgroundAppEvent): Promise<void> {
    const calls: Array<Promise<void>> = [];
    for (const task of this.tasks.values()) {
      if (!isActiveTaskStatus(task.status)) continue;
      for (const handler of Array.from(
        task.appEventListeners.get(event) ?? []
      )) {
        calls.push(
          Promise.resolve(handler()).catch(err => {
            logWarn(`[BackgroundTaskStore] event "${event}" handler failed`, {
              taskId: task.id,
              error: err,
            });
          })
        );
      }
    }
    await Promise.all(calls);
  }

  /** Cancels all remaining tasks when tearing down a notebook provider. */
  async disposeAll(): Promise<void> {
    await Promise.all(
      Array.from(this.tasks.values())
        .filter(task => isActiveTaskStatus(task.status))
        .map(task => this.cancelTask(task.id))
    );
    this.tasks.clear();
    this.writer.dispose();
    this.recordLabels.clear();
    this.recordFirstTaskAt.clear();
    this.setAlerts([]);
  }
}
