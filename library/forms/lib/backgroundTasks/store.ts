// SPDX-License-Identifier: Apache-2.0
import {
  createAsyncMutex,
  createAsyncSemaphore,
  type DataEngine,
  type FormDataEntry,
} from '@faims3/data-model';
import {logError, logWarn} from '../logging';
import {storeFieldAttachment} from '../storeFieldAttachment';
import {
  BackgroundAppEvent,
  BackgroundTaskConfig,
  BackgroundTaskScope,
  BackgroundTaskServices,
  BackgroundTaskSnapshot,
  BackgroundTaskStatus,
  describeTaskRecord,
  DetachedRecordLease,
  FormSessionHandle,
  isActiveTaskStatus,
  NavigateToFieldTarget,
  ScopeBoundaryCheckInput,
  ScopeBoundaryEvaluation,
  TaskAlertConfig,
  TaskAlertResponse,
  TaskAlertSnapshot,
  TaskControlAction,
  TaskFieldAdapter,
  TaskProgress,
  TaskRunContext,
} from './types';

interface InternalTask<TMeta = unknown, TData = unknown> {
  id: string;
  config: BackgroundTaskConfig<TMeta, TData>;
  scope: BackgroundTaskScope;
  status: BackgroundTaskStatus;
  progress?: TaskProgress;
  meta: TMeta;
  controls: TaskControlAction[];
  error?: string;
  degradedReason?: string | null;
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
  abortController: AbortController;
  actionListeners: Set<(actionId: string) => void | Promise<void>>;
  appEventListeners: Map<BackgroundAppEvent, Set<() => void | Promise<void>>>;
  completionPromise: Promise<void>;
  resolveCompletion: () => void;
  ctx?: TaskRunContext<TMeta, TData>;
  hasUnsavedData: boolean;
  disposed: boolean;
}

interface OpenAlert {
  snapshot: TaskAlertSnapshot;
  resolve: (response: TaskAlertResponse) => void;
}

/** Options for a `BackgroundTaskStore`; `services` are needed to save with no form open. */
export interface BackgroundTaskStoreOptions {
  projectId: string;
  mode: 'full' | 'preview';
  services?: BackgroundTaskServices;
  onNavigateToField?: (target: NavigateToFieldTarget) => void;
}

/** Longest a background save waits for a form that is loading. */
const ATTACH_BARRIER_TIMEOUT_MS = 10_000;

/** How long a task stays listed once it is saved or discarded. */
export const FINISHED_TASK_LINGER_MS = 5_000;

let alertIdCounter = 0;
let taskIdCounter = 0;
function nextTaskId(): string {
  taskIdCounter += 1;
  return `bgtask-${Date.now()}-${taskIdCounter}`;
}

/** Key for a field in `mountedFields`. */
function fieldMountKey(recordId: string, fieldId: string): string {
  return `${recordId}::${fieldId}`;
}

/**
 * External observable store managing form background tasks across section
 * swaps, child-form navigation, and detached PouchDB persistence.
 */
export class BackgroundTaskStore {
  readonly projectId: string;
  readonly mode: 'full' | 'preview';
  private services?: BackgroundTaskServices;
  private onNavigateToField?: (target: NavigateToFieldTarget) => void;

  private readonly tasks = new Map<string, InternalTask<any, any>>();
  private readonly sessions = new Map<string, FormSessionHandle>();
  private readonly leases = new Map<string, DetachedRecordLease>();
  private readonly mountedFields = new Map<string, number>();
  /** Latest known HRID of each record, by record ID. See `setRecordLabel`. */
  private readonly recordLabels = new Map<string, string>();
  /** When each record's first task began, by record ID */
  private readonly recordFirstTaskAt = new Map<string, number>();
  private readonly recordMutexes = new Map<
    string,
    ReturnType<typeof createAsyncMutex>
  >();
  private readonly concurrencySemaphores = new Map<
    string,
    ReturnType<typeof createAsyncSemaphore>
  >();
  private readonly exclusiveOwners = new Map<string, string>();
  private readonly listeners = new Set<() => void>();

  /** Records currently transitioning from detached -> attached in EditRecordPage */
  private readonly attachingBarriers = new Map<
    string,
    {promise: Promise<void>; resolve: () => void}
  >();

  private cachedSnapshots: BackgroundTaskSnapshot[] = [];
  private snapshotDirty = true;

  /** Alerts waiting for a response, oldest first */
  private openAlerts: OpenAlert[] = [];
  private alertSnapshots: TaskAlertSnapshot[] = [];

  constructor(options: BackgroundTaskStoreOptions) {
    this.projectId = options.projectId;
    this.mode = options.mode;
    this.services = options.services;
    this.onNavigateToField = options.onNavigateToField;
  }

  /** Updates the given options. Leaving one undefined keeps its current value. */
  updateOptions(
    options: Pick<BackgroundTaskStoreOptions, 'services' | 'onNavigateToField'>
  ): void {
    if (options.services !== undefined) {
      this.services = options.services;
    }
    if (options.onNavigateToField !== undefined) {
      this.onNavigateToField = options.onNavigateToField;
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
    const mountCount =
      this.mountedFields.get(
        fieldMountKey(task.config.recordId, task.config.fieldId)
      ) ?? 0;
    return {
      id: task.id,
      recordId: task.config.recordId,
      formId: task.config.formId,
      fieldId: task.config.fieldId,
      sectionId: task.config.sectionId,
      label: task.config.label,
      typeBadge: task.config.typeBadge,
      formLabel: task.config.formLabel,
      recordLabel:
        this.recordLabels.get(task.config.recordId) ?? task.config.recordLabel,
      fieldLabel: task.config.fieldLabel,
      kind: task.config.kind,
      scope: task.scope,
      onLeaveScope: task.config.onLeaveScope,
      allowPromoteToNotebook: task.config.allowPromoteToNotebook ?? false,
      dedupeKey: task.config.dedupeKey,
      exclusiveKey: task.config.exclusiveKey,
      trayVisibility: task.config.trayVisibility ?? 'always',
      status: task.status,
      progress: task.progress,
      meta: task.meta,
      controls: task.controls,
      error: task.error,
      degradedReason: task.degradedReason,
      createdAt: task.createdAt,
      recordFirstTaskAt: this.recordFirstTaskAt.get(task.config.recordId),
      updatedAt: task.updatedAt,
      completedAt: task.completedAt,
      hasUnsavedData: task.hasUnsavedData,
      isRecordAttached: this.sessions.has(task.config.recordId),
      isFieldMounted: mountCount > 0,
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

  /** Alerts waiting for a response, oldest first. */
  getAlerts = (): TaskAlertSnapshot[] => this.alertSnapshots;

  private setOpenAlerts(alerts: OpenAlert[]): void {
    this.openAlerts = alerts;
    this.alertSnapshots = alerts.map(alert => alert.snapshot);
    this.emitChange();
  }

  private raiseAlert(
    task: InternalTask<any, any>,
    config: TaskAlertConfig
  ): Promise<TaskAlertResponse> {
    // The task has gone, or has finished and would have closed this alert
    if (
      task.disposed ||
      (!isActiveTaskStatus(task.status) && !config.outlivesTask)
    )
      return Promise.resolve({type: 'withdrawn'});
    if (config.key !== undefined) {
      this.withdrawAlerts(
        alert => alert.taskId === task.id && alert.key === config.key
      );
    }
    alertIdCounter += 1;
    const snapshot: TaskAlertSnapshot = {
      ...config,
      id: `bgalert-${alertIdCounter}`,
      taskId: task.id,
      source: describeTaskRecord(this.toSnapshot(task)),
      actions: config.actions?.length
        ? config.actions
        : [{id: 'ok', label: 'OK', variant: 'contained'}],
    };
    return new Promise(resolve => {
      this.setOpenAlerts([...this.openAlerts, {snapshot, resolve}]);
    });
  }

  private withdrawAlerts(matches: (alert: TaskAlertSnapshot) => boolean): void {
    const withdrawn = this.openAlerts.filter(a => matches(a.snapshot));
    if (withdrawn.length === 0) return;
    this.setOpenAlerts(this.openAlerts.filter(a => !withdrawn.includes(a)));
    withdrawn.forEach(alert => alert.resolve({type: 'withdrawn'}));
  }

  private takeAlert(alertId: string): OpenAlert | undefined {
    const alert = this.openAlerts.find(a => a.snapshot.id === alertId);
    if (alert) this.setOpenAlerts(this.openAlerts.filter(a => a !== alert));
    return alert;
  }

  /** Answers an alert with one of its actions, closing it. */
  async respondToAlert(alertId: string, actionId: string): Promise<void> {
    const action = this.alertSnapshots
      .find(a => a.id === alertId)
      ?.actions.find(a => a.id === actionId);
    // Already answered or withdrawn, such as by a double tap
    if (!action) return;
    const alert = this.takeAlert(alertId);
    if (!alert) return;

    alert.resolve({type: 'action', actionId});
    try {
      await action.onSelect?.();
    } catch (err) {
      logError(
        new Error(`[BackgroundTaskStore] Alert action "${actionId}" failed`),
        {taskId: alert.snapshot.taskId, error: err}
      );
    }
    if (action.taskAction) {
      await this.dispatchAction(alert.snapshot.taskId, action.taskAction);
    }
  }

  /** Closes an alert without choosing an action. */
  dismissAlert(alertId: string): void {
    this.takeAlert(alertId)?.resolve({type: 'dismissed'});
  }

  // ---------------------------------------------------------------------------
  // Per-record mutex & concurrency pools
  // ---------------------------------------------------------------------------

  private getRecordMutex(recordId: string) {
    let mutex = this.recordMutexes.get(recordId);
    if (!mutex) {
      mutex = createAsyncMutex();
      this.recordMutexes.set(recordId, mutex);
    }
    return mutex;
  }

  /**
   * Serializes external record operations (such as parent RelatedRecord link
   * updates during "Create another child") against detached background writes.
   */
  runExclusiveForRecord<T>(recordId: string, fn: () => Promise<T>): Promise<T> {
    return this.getRecordMutex(recordId)(fn);
  }

  private getConcurrencySemaphore(key: string, max: number) {
    let sem = this.concurrencySemaphores.get(key);
    if (!sem) {
      sem = createAsyncSemaphore(max);
      this.concurrencySemaphores.set(key, sem);
    }
    return sem;
  }

  // ---------------------------------------------------------------------------
  // Field mount tracking
  // ---------------------------------------------------------------------------

  /** Records that a field is on screen, until the returned function is called. */
  registerFieldMount(recordId: string, fieldId: string): () => void {
    const key = fieldMountKey(recordId, fieldId);
    this.mountedFields.set(key, (this.mountedFields.get(key) ?? 0) + 1);
    this.emitChange();
    return () => {
      const next = Math.max(0, (this.mountedFields.get(key) ?? 1) - 1);
      if (next === 0) {
        this.mountedFields.delete(key);
      } else {
        this.mountedFields.set(key, next);
      }
      this.emitChange();
    };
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
  // Form session attachment & detached revision lease handoff
  // ---------------------------------------------------------------------------

  /**
   * Called by `EditRecordPage` before querying fresh hydrated form data.
   * Waits for any in-flight detached DB write on `recordId` to settle, pauses
   * detached writes during the mount window, and returns any active working
   * revision lease so `EditableFormManager` can adopt it without creating an
   * extra revision.
   */
  async prepareForAttach(
    recordId: string
  ): Promise<DetachedRecordLease | undefined> {
    // Raise the barrier before waiting for writes already under way. A write
    // that started in between would land while the form loads, so the form
    // would open on old data and could later save over it.
    if (!this.attachingBarriers.has(recordId)) {
      let resolve!: () => void;
      const promise = new Promise<void>(r => {
        resolve = r;
      });
      this.attachingBarriers.set(recordId, {promise, resolve});
    }

    try {
      return await this.getRecordMutex(recordId)(() =>
        this.getCurrentLease(recordId)
      );
    } catch (err) {
      this.cancelPrepareForAttach(recordId);
      throw err;
    }
  }

  /**
   * Releases an attach barrier if EditRecordPage fails to load or unmounts
   * before EditableFormManager mounts.
   */
  cancelPrepareForAttach(recordId: string): void {
    const barrier = this.attachingBarriers.get(recordId);
    if (barrier) {
      this.attachingBarriers.delete(recordId);
      barrier.resolve();
    }
  }

  /**
   * Routes saves for a record through its open form. The returned function hands
   * the form's working revision to the store if a task may still save to it.
   */
  registerFormSession(handle: FormSessionHandle): () => void {
    this.sessions.set(handle.recordId, handle);
    // Let writes that waited for this form carry on, now through its session
    const barrier = this.attachingBarriers.get(handle.recordId);
    if (barrier) {
      this.attachingBarriers.delete(handle.recordId);
      barrier.resolve();
    }

    this.emitChange();
    void this.notifyActiveTasks('form:attached', handle.recordId);

    return () => {
      // Only unregister if this handle is still the active one
      if (this.sessions.get(handle.recordId) !== handle) {
        return;
      }

      if (this.needsLease(handle.recordId)) {
        this.leases.set(handle.recordId, {
          projectId: handle.projectId,
          recordId: handle.recordId,
          formId: handle.formId,
          revisionId: handle.getWorkingRevisionId(),
          mode: handle.mode,
          hasCreatedWorkingRevision: handle.hasCreatedWorkingRevision(),
          activeUser: handle.activeUser,
          updatedAt: Date.now(),
        });
      } else {
        this.leases.delete(handle.recordId);
      }

      this.sessions.delete(handle.recordId);
      this.emitChange();
      void this.notifyActiveTasks('form:detached', handle.recordId);
    };
  }

  /**
   * The lease on a detached record, dropped if its revision is no longer a
   * head: something else (another screen, or a synced edit) has since revised
   * the record, and writes to the old revision would not show up on it.
   *
   * Call inside `runExclusiveForRecord` when writing to the result.
   */
  async getCurrentLease(
    recordId: string
  ): Promise<DetachedRecordLease | undefined> {
    const lease = this.leases.get(recordId);
    if (!lease || !this.services) return lease;
    const heads = await this.services.dataEngine().hydrated.getHeads(recordId);
    if (heads.includes(lease.revisionId)) return lease;
    if (this.leases.get(recordId) === lease) this.leases.delete(recordId);
    return undefined;
  }

  /**
   * Whether a detached record's lease may still be written to: by an active
   * task, or by retrying a failed one. A retry without the lease would add a
   * revision, which a record still open in 'new' mode cannot be saved on.
   */
  private needsLease(recordId: string): boolean {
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

  private releaseLeaseIfUnused(recordId: string): void {
    if (!this.sessions.has(recordId) && !this.needsLease(recordId)) {
      this.leases.delete(recordId);
    }
  }

  /** The active task holding `exclusiveKey`, if any. */
  getExclusiveLockOwner(
    exclusiveKey: string
  ): BackgroundTaskSnapshot | undefined {
    const ownerId = this.exclusiveOwners.get(exclusiveKey);
    if (!ownerId) return undefined;
    const task = this.tasks.get(ownerId);
    if (!task || !isActiveTaskStatus(task.status)) {
      this.exclusiveOwners.delete(exclusiveKey);
      return undefined;
    }
    return this.toSnapshot(task);
  }

  // ---------------------------------------------------------------------------
  // Dual-path Record Write Bridge
  // ---------------------------------------------------------------------------

  private createFieldAdapter<TData>(
    recordId: string,
    formId: string,
    fieldId: string
  ): TaskFieldAdapter<TData> {
    const ensureDetachedLease = async (): Promise<DetachedRecordLease> => {
      const existing = await this.getCurrentLease(recordId);
      if (existing) {
        return existing;
      }
      if (!this.services) {
        throw new Error(
          'BackgroundTaskStore: services are not configured for detached writes'
        );
      }
      const engine = this.services.dataEngine();
      const headRevisionId = await engine.form.getCurrentRevisionId({recordId});
      const lease: DetachedRecordLease = {
        projectId: this.projectId,
        recordId,
        formId,
        revisionId: headRevisionId,
        mode: 'parent',
        hasCreatedWorkingRevision: false,
        activeUser: this.services.user,
        updatedAt: Date.now(),
      };
      this.leases.set(recordId, lease);
      return lease;
    };

    const ensureLeasedWorkingRevision = async (
      lease: DetachedRecordLease
    ): Promise<string> => {
      if (!this.services) {
        throw new Error(
          'BackgroundTaskStore: services are not configured for detached writes'
        );
      }
      const engine = this.services.dataEngine();
      if (lease.mode === 'parent' && !lease.hasCreatedWorkingRevision) {
        const newRevision = await engine.form.createRevision({
          recordId,
          revisionId: lease.revisionId,
          createdBy: lease.activeUser,
        });
        lease.revisionId = newRevision._id;
        lease.hasCreatedWorkingRevision = true;
        lease.updatedAt = Date.now();
      } else if (!lease.hasCreatedWorkingRevision) {
        lease.hasCreatedWorkingRevision = true;
        lease.updatedAt = Date.now();
      }
      return lease.revisionId;
    };

    /**
     * Rewrites this field's entry on the leased revision. Reads the latest
     * stored data first, so sibling edits (e.g. newly linked child records)
     * are preserved.
     */
    const writeDetachedEntry = async (
      engine: DataEngine,
      lease: DetachedRecordLease,
      revisionId: string,
      update: (entry: FormDataEntry) => FormDataEntry
    ): Promise<void> => {
      const current = await engine.form.getExistingFormData({
        recordId,
        revisionId,
      });
      await engine.form.updateRevision({
        revisionId,
        recordId,
        update: {
          ...current.data,
          [fieldId]: update(current.data[fieldId] ?? {}),
        },
        mode: lease.mode,
        updatedBy: lease.activeUser,
        bumpRevisionUpdatedAt: true,
        bumpRecordUpdatedAt: true,
      });
      lease.updatedAt = Date.now();
      // Already read, so this picks up edits from other devices for free
      this.setRecordLabel(recordId, current.context.hrid);
    };

    const waitForAttachBarrierIfNeeded = async () => {
      const barrier = this.attachingBarriers.get(recordId);
      if (barrier) {
        // Limited, because a form that fails to appear must not hold up saves
        await Promise.race([
          barrier.promise,
          new Promise<void>(r => setTimeout(r, ATTACH_BARRIER_TIMEOUT_MS)),
        ]);
      }
    };

    return {
      readData: async (): Promise<TData | undefined> => {
        const session = this.sessions.get(recordId);
        if (session) {
          return session.getFieldEntry(fieldId)?.data as TData | undefined;
        }
        if (this.mode === 'preview' || !this.services) {
          return undefined;
        }
        const lease = this.leases.get(recordId);
        const formData = await this.services
          .dataEngine()
          .form.getExistingFormData({
            recordId,
            revisionId: lease?.revisionId,
          });
        return formData.data[fieldId]?.data as TData | undefined;
      },

      updateData: async (
        updater: (prev: TData | undefined) => TData,
        opts?: {commit?: 'debounced' | 'immediate'}
      ): Promise<void> => {
        await waitForAttachBarrierIfNeeded();

        await this.getRecordMutex(recordId)(async () => {
          const session = this.sessions.get(recordId);
          if (session) {
            session.updateFieldData(fieldId, prev =>
              updater(prev as TData | undefined)
            );
            if (opts?.commit === 'immediate') {
              await session.flushSave();
            }
            return;
          }

          if (this.mode === 'preview' || !this.services) {
            return;
          }

          const engine = this.services.dataEngine();
          const lease = await ensureDetachedLease();
          const revisionId = await ensureLeasedWorkingRevision(lease);

          await writeDetachedEntry(engine, lease, revisionId, entry => ({
            ...entry,
            data: updater(entry.data as TData | undefined),
          }));
        });
      },

      storeAttachment: async ({updateData, ...file}): Promise<string> => {
        await waitForAttachBarrierIfNeeded();

        return this.getRecordMutex(recordId)(async () => {
          const session = this.sessions.get(recordId);
          if (session) {
            const attachmentId = await session.addAttachment({
              fieldId,
              ...file,
            });
            if (updateData) {
              session.updateFieldData(fieldId, prev =>
                updateData(prev as TData | undefined, attachmentId)
              );
            }
            await session.flushSave();
            return attachmentId;
          }

          if (this.mode === 'preview' || !this.services) {
            return `preview-attachment-${Date.now()}`;
          }

          const engine = this.services.dataEngine();
          const lease = await ensureDetachedLease();
          const attachment = await storeFieldAttachment({
            file,
            service: this.services.attachmentEngine(),
            recordId,
            createdBy: lease.activeUser,
            getRevisionId: () => ensureLeasedWorkingRevision(lease),
          });
          const {attachmentId} = attachment;
          await writeDetachedEntry(engine, lease, lease.revisionId, entry => ({
            ...entry,
            attachments: [attachment, ...(entry.attachments ?? [])],
            data: updateData
              ? updateData(entry.data as TData | undefined, attachmentId)
              : entry.data,
          }));
          return attachmentId;
        });
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Task Registration & Execution
  // ---------------------------------------------------------------------------

  /**
   * Starts a task and returns its ID. If an active task has the same `dedupeKey`,
   * returns that task's ID and starts nothing.
   *
   * @throws if another active task holds `exclusiveKey`, unless `conflictPolicy`
   * is 'replace', which cancels that task.
   */
  registerTask<TMeta = unknown, TData = unknown>(
    config: BackgroundTaskConfig<TMeta, TData>
  ): string {
    // 1. Deduplicate active task with the same dedupeKey
    if (config.dedupeKey) {
      for (const existing of this.tasks.values()) {
        if (
          existing.config.dedupeKey === config.dedupeKey &&
          isActiveTaskStatus(existing.status)
        ) {
          return existing.id;
        }
      }
    }

    // 2. Enforce exclusiveKey mutual exclusion
    if (config.exclusiveKey) {
      const currentOwnerId = this.exclusiveOwners.get(config.exclusiveKey);
      if (currentOwnerId) {
        const owner = this.tasks.get(currentOwnerId);
        if (owner && isActiveTaskStatus(owner.status)) {
          if (config.conflictPolicy === 'replace') {
            void this.cancelTask(owner.id);
          } else {
            throw new Error(
              `Another task ("${owner.config.label}") is already using "${config.exclusiveKey}".`
            );
          }
        }
      }
    }

    const id = nextTaskId();
    const now = Date.now();
    let resolveCompletion!: () => void;
    const completionPromise = new Promise<void>(resolve => {
      resolveCompletion = resolve;
    });

    const task: InternalTask<TMeta, TData> = {
      id,
      config,
      scope: config.scope,
      status: 'queued',
      meta: config.initialMeta,
      controls: config.controls ? [...config.controls] : [],
      createdAt: now,
      updatedAt: now,
      abortController: new AbortController(),
      actionListeners: new Set(),
      appEventListeners: new Map(),
      completionPromise,
      resolveCompletion,
      hasUnsavedData: false,
      disposed: false,
    };

    this.tasks.set(id, task);
    if (!this.recordFirstTaskAt.has(config.recordId)) {
      this.recordFirstTaskAt.set(config.recordId, now);
    }
    if (config.exclusiveKey) {
      this.exclusiveOwners.set(config.exclusiveKey, id);
    }

    this.emitChange();
    void this.executeTask(task);
    return id;
  }

  private createRunContext<TMeta, TData>(
    task: InternalTask<TMeta, TData>
  ): TaskRunContext<TMeta, TData> {
    const fallbackServices: BackgroundTaskServices = this.services ?? {
      dataEngine: () => {
        throw new Error('DataEngine unavailable in preview mode');
      },
      attachmentEngine: () => {
        throw new Error('AttachmentEngine unavailable in preview mode');
      },
      platform: 'web',
      user: 'preview-user',
    };

    return {
      taskId: task.id,
      recordId: task.config.recordId,
      formId: task.config.formId,
      fieldId: task.config.fieldId,
      signal: task.abortController.signal,
      field: this.createFieldAdapter<TData>(
        task.config.recordId,
        task.config.formId,
        task.config.fieldId
      ),
      services: fallbackServices,
      reportProgress: progress => {
        task.progress = progress;
        task.updatedAt = Date.now();
        this.emitChange();
      },
      updateMeta: updater => {
        task.meta = updater(task.meta);
        task.updatedAt = Date.now();
        this.emitChange();
      },
      getMeta: () => task.meta,
      setStatus: status => {
        // A pause can finish after a stop, and must not revive the task
        if (!isActiveTaskStatus(task.status) || task.status === 'completing') {
          return;
        }
        task.status = status;
        task.updatedAt = Date.now();
        this.emitChange();
      },
      setDegraded: reason => {
        task.degradedReason = reason;
        if (reason && task.status === 'running') {
          task.status = 'degraded';
        } else if (!reason && task.status === 'degraded') {
          task.status = 'running';
        }
        task.updatedAt = Date.now();
        this.emitChange();
      },
      setControls: controls => {
        task.controls = [...controls];
        task.updatedAt = Date.now();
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
        let set = task.appEventListeners.get(event);
        if (!set) {
          set = new Set();
          task.appEventListeners.set(event, set);
        }
        set.add(handler);
        return () => {
          set?.delete(handler);
        };
      },
      isRecordAttached: () => this.sessions.has(task.config.recordId),
    };
  }

  private async executeTask<TMeta, TData>(
    task: InternalTask<TMeta, TData>
  ): Promise<void> {
    const runBody = async () => {
      if (task.abortController.signal.aborted) {
        this.finalizeTask(task, 'cancelled');
        return;
      }

      const ctx = this.createRunContext(task);
      task.ctx = ctx;
      task.status = 'running';
      task.error = undefined;
      task.updatedAt = Date.now();
      this.emitChange();

      try {
        await task.config.run(ctx);
        const statusAfterRun = task.status as BackgroundTaskStatus;
        if (statusAfterRun !== 'cancelled' && statusAfterRun !== 'failed') {
          this.finalizeTask(task, 'completed');
        }
      } catch (err) {
        const statusOnErr = task.status as BackgroundTaskStatus;
        if (
          task.abortController.signal.aborted ||
          statusOnErr === 'cancelled'
        ) {
          this.finalizeTask(task, 'cancelled');
          return;
        }
        const message =
          err instanceof Error ? err.message : 'Background task failed.';
        logError(new Error(`[BackgroundTaskStore] Task ${task.id} failed`), {
          taskId: task.id,
          label: task.config.label,
          error: err,
        });
        task.error = message;
        this.finalizeTask(task, 'failed');
      }
    };

    const group = task.config.concurrencyGroup;
    if (group) {
      const sem = this.getConcurrencySemaphore(group.key, group.max);
      await sem(runBody);
    } else {
      await runBody();
    }
  }

  private finalizeTask(
    task: InternalTask<any, any>,
    status: 'completed' | 'failed' | 'cancelled'
  ): void {
    task.status = status;
    if (status !== 'failed') task.hasUnsavedData = false;
    task.completedAt = Date.now();
    task.updatedAt = task.completedAt;
    // What it was last doing, such as "Saving…", is no longer true
    task.progress = undefined;
    task.degradedReason = null;
    task.controls =
      status === 'failed'
        ? [{id: 'retry', label: 'Retry', icon: 'retry', color: 'primary'}]
        : [];

    if (
      task.config.exclusiveKey &&
      this.exclusiveOwners.get(task.config.exclusiveKey) === task.id
    ) {
      this.exclusiveOwners.delete(task.config.exclusiveKey);
    }

    this.releaseLeaseIfUnused(task.config.recordId);
    this.withdrawAlerts(
      alert =>
        alert.taskId === task.id &&
        (status === 'cancelled' || !alert.outlivesTask)
    );

    task.resolveCompletion();
    this.emitChange();

    // A failed task stays until the user retries or dismisses it
    if (status !== 'failed') {
      setTimeout(() => this.removeFinishedTask(task), FINISHED_TASK_LINGER_MS);
    }
  }

  /** Unlike dismissing it, this leaves open any alerts that outlive the task. */
  private removeFinishedTask(task: InternalTask<any, any>): void {
    if (this.tasks.get(task.id) !== task) return;
    this.disposeTaskResources(task);
    this.tasks.delete(task.id);
    this.emitChange();
  }

  // ---------------------------------------------------------------------------
  // Task Actions & Controls
  // ---------------------------------------------------------------------------

  /**
   * Runs a control's action. Retry, stop and cancel are handled here, and others
   * go to the task's own handlers. Failures are recorded or logged, not thrown.
   */
  async dispatchAction(taskId: string, actionId: string): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task) return;

    if (actionId === 'retry' && task.status === 'failed') {
      try {
        await this.retryTask(taskId);
      } catch (err) {
        // Shown with the task, which is still failed and can be retried later
        task.error = err instanceof Error ? err.message : 'Could not retry.';
        this.emitChange();
      }
      return;
    }

    if (actionId === 'stop') {
      await this.stopTask(taskId);
      return;
    }

    if (actionId === 'cancel') {
      await this.cancelTask(taskId);
      return;
    }

    for (const listener of Array.from(task.actionListeners)) {
      try {
        await listener(actionId);
      } catch (err) {
        logError(
          new Error(`[BackgroundTaskStore] Action "${actionId}" failed`),
          {
            taskId,
            error: err,
          }
        );
      }
    }
  }

  /**
   * Stops an active task and waits for its final save. Resolves even if that save
   * fails, so check the task's status, or use `stopAndCommitTaskIds`.
   */
  async stopTask(taskId: string): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task || !isActiveTaskStatus(task.status)) return;

    task.status = 'completing';
    // Both are about the work that is ending. The task can still report on its
    // final save.
    task.progress = undefined;
    task.controls = [];
    task.updatedAt = Date.now();
    this.emitChange();

    for (const listener of Array.from(task.actionListeners)) {
      try {
        await listener('stop');
      } catch (err) {
        logWarn('[BackgroundTaskStore] stop action listener failed', {
          taskId,
          error: err,
        });
      }
    }

    if (task.config.onStop && task.ctx) {
      try {
        await task.config.onStop(task.ctx);
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : 'Failed to stop background task.';
        task.error = message;
        this.finalizeTask(task, 'failed');
        return;
      }
    }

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

    for (const listener of Array.from(task.actionListeners)) {
      try {
        await listener('cancel');
      } catch (err) {
        logWarn('[BackgroundTaskStore] cancel action listener failed', {
          taskId,
          error: err,
        });
      }
    }

    if (task.config.onCancel && task.ctx) {
      try {
        await task.config.onCancel(task.ctx);
      } catch (err) {
        logWarn('[BackgroundTaskStore] onCancel failed', {taskId, error: err});
      }
    }

    this.finalizeTask(task, 'cancelled');
    this.disposeTaskResources(task);
  }

  /**
   * Runs a failed task again. Resolves once it has restarted, not finished.
   *
   * @throws if another active task holds its `exclusiveKey`.
   */
  async retryTask(taskId: string): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task || task.status !== 'failed') return;

    if (task.config.exclusiveKey) {
      const ownerId = this.exclusiveOwners.get(task.config.exclusiveKey);
      if (ownerId && ownerId !== task.id) {
        const owner = this.tasks.get(ownerId);
        if (owner && isActiveTaskStatus(owner.status)) {
          throw new Error(`Stop "${owner.config.label}" first, then retry.`);
        }
      }
      this.exclusiveOwners.set(task.config.exclusiveKey, task.id);
    }

    // What they say about the failure no longer holds
    this.withdrawAlerts(alert => alert.taskId === task.id);

    let resolveCompletion!: () => void;
    task.completionPromise = new Promise<void>(resolve => {
      resolveCompletion = resolve;
    });
    task.resolveCompletion = resolveCompletion;
    task.abortController = new AbortController();
    task.actionListeners.clear();
    task.appEventListeners.clear();
    task.error = undefined;
    task.completedAt = undefined;
    task.status = 'queued';
    task.controls = task.config.controls ? [...task.config.controls] : [];
    task.updatedAt = Date.now();
    this.emitChange();

    void this.executeTask(task);
  }

  /** Changes how far the user can go before an active task is affected. */
  promoteTaskScope(taskId: string, scope: BackgroundTaskScope): void {
    const task = this.tasks.get(taskId);
    if (!task || !isActiveTaskStatus(task.status)) return;
    task.scope = scope;
    task.updatedAt = Date.now();
    this.emitChange();
  }

  /** Removes a finished task, dropping any data it failed to save. */
  dismissTask(taskId: string): void {
    const task = this.tasks.get(taskId);
    if (!task || isActiveTaskStatus(task.status)) return;
    this.withdrawAlerts(alert => alert.taskId === taskId);
    this.disposeTaskResources(task);
    this.tasks.delete(taskId);
    this.releaseLeaseIfUnused(task.config.recordId);
    this.emitChange();
  }

  private disposeTaskResources(task: InternalTask<any, any>): void {
    if (task.disposed) return;
    task.disposed = true;
    try {
      task.config.onDispose?.(task.meta);
    } catch (err) {
      logWarn('[BackgroundTaskStore] onDispose threw', {
        taskId: task.id,
        error: err,
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Scope Boundary Evaluation & Resolution
  // ---------------------------------------------------------------------------

  /**
   * Finds the tasks a navigation would affect, grouped by exit policy. Changes
   * nothing. Leaving the notebook also counts failed tasks with unsaved data.
   */
  evaluateScopeBoundary(
    input: ScopeBoundaryCheckInput
  ): ScopeBoundaryEvaluation {
    const crossingTasks: BackgroundTaskSnapshot[] = [];
    const flushTasks: BackgroundTaskSnapshot[] = [];
    const confirmTasks: BackgroundTaskSnapshot[] = [];
    const stopAndCommitTasks: BackgroundTaskSnapshot[] = [];
    const blockTasks: BackgroundTaskSnapshot[] = [];
    const cancelTasks: BackgroundTaskSnapshot[] = [];

    const nextLineageSet = new Set(input.nextLineageRecordIds ?? []);

    for (const task of this.tasks.values()) {
      if (!isActiveTaskStatus(task.status)) {
        // A failed task can still be retried anywhere in the notebook, but its
        // unsaved data is lost with the store.
        if (
          input.leavingNotebook &&
          task.status === 'failed' &&
          task.hasUnsavedData
        ) {
          const snapshot = this.toSnapshot(task);
          crossingTasks.push(snapshot);
          confirmTasks.push(snapshot);
        }
        continue;
      }

      let crosses = false;
      switch (task.scope) {
        case 'field':
          crosses = true;
          break;
        case 'record':
          crosses =
            Boolean(input.leavingNotebook) ||
            input.nextRecordId !== task.config.recordId;
          break;
        case 'lineage':
          crosses =
            Boolean(input.leavingNotebook) ||
            (input.nextRecordId !== task.config.recordId &&
              !nextLineageSet.has(task.config.recordId));
          break;
        case 'notebook':
          crosses = Boolean(input.leavingNotebook);
          break;
      }

      if (!crosses) continue;

      const snapshot = this.toSnapshot(task);
      crossingTasks.push(snapshot);
      switch (task.config.onLeaveScope) {
        case 'flush':
          flushTasks.push(snapshot);
          break;
        case 'confirm':
          confirmTasks.push(snapshot);
          break;
        case 'stop-and-commit':
          stopAndCommitTasks.push(snapshot);
          break;
        case 'block':
          blockTasks.push(snapshot);
          break;
        case 'cancel':
          cancelTasks.push(snapshot);
          break;
      }
    }

    return {
      crossingTasks,
      flushTasks,
      confirmTasks,
      stopAndCommitTasks,
      blockTasks,
      cancelTasks,
    };
  }

  /**
   * Carries out the exit policies that need no input from the user, before a
   * navigation that crosses these tasks' scopes.
   *
   * @throws if a task fails to save, in which case do not navigate.
   */
  async applyAutomaticExitPolicies({
    flushTasks,
    stopAndCommitTasks,
    cancelTasks,
  }: ScopeBoundaryEvaluation): Promise<void> {
    await this.flushTaskIds(flushTasks.map(t => t.id));
    await this.stopAndCommitTaskIds(stopAndCommitTasks.map(t => t.id));
    await this.cancelTaskIds(cancelTasks.map(t => t.id));
  }

  /** Waits for active tasks to finish by themselves, whether or not they succeed. */
  async flushTaskIds(taskIds: string[]): Promise<void> {
    const pending: Promise<void>[] = [];
    for (const id of taskIds) {
      const task = this.tasks.get(id);
      if (task && isActiveTaskStatus(task.status)) {
        pending.push(task.completionPromise);
      }
    }
    await Promise.all(pending);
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
      await this.retryTask(task.id);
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

  /** Cancels the given tasks, as `cancelTask` does. */
  async cancelTaskIds(taskIds: string[]): Promise<void> {
    await Promise.all(taskIds.map(id => this.cancelTask(id)));
  }

  // ---------------------------------------------------------------------------
  // App / Lifecycle Events & Navigation
  // ---------------------------------------------------------------------------

  /** Tells every active task about an app event, and waits for their handlers. */
  async emitAppEvent(event: BackgroundAppEvent): Promise<void> {
    await this.notifyActiveTasks(event);
  }

  private async notifyActiveTasks(
    event: BackgroundAppEvent,
    recordId?: string
  ): Promise<void> {
    const calls: Array<Promise<void>> = [];
    for (const task of this.tasks.values()) {
      if (!isActiveTaskStatus(task.status)) continue;
      if (recordId !== undefined && task.config.recordId !== recordId) continue;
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

  /**
   * Shows a task's field: within its form if that is open, or else by asking the
   * app to open it.
   */
  navigateToTaskField(taskId: string): void {
    const task = this.tasks.get(taskId);
    if (!task) return;

    const session = this.sessions.get(task.config.recordId);
    if (session?.navigateToField) {
      session.navigateToField(task.config.fieldId);
      return;
    }

    this.onNavigateToField?.({
      recordId: task.config.recordId,
      formId: task.config.formId,
      fieldId: task.config.fieldId,
      sectionId: task.config.sectionId,
    });
  }

  /**
   * Stops/cancels all remaining active tasks when tearing down a notebook
   * provider.
   */
  async disposeAll(): Promise<void> {
    await this.emitAppEvent('notebook:removed');
    const activeIds: string[] = [];
    for (const task of this.tasks.values()) {
      if (isActiveTaskStatus(task.status)) {
        activeIds.push(task.id);
      }
    }
    await Promise.all(activeIds.map(id => this.cancelTask(id)));
    for (const task of this.tasks.values()) {
      this.disposeTaskResources(task);
    }
    this.withdrawAlerts(() => true);
    this.tasks.clear();
    this.sessions.clear();
    this.leases.clear();
    this.recordLabels.clear();
    this.recordFirstTaskAt.clear();
    this.exclusiveOwners.clear();
    this.emitChange();
  }
}
