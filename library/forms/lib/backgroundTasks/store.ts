// SPDX-License-Identifier: Apache-2.0
import type {AvpUpdateMode, FormDataEntry} from '@faims3/data-model';
import {logError, logWarn} from '../logging';
import {
  isBlockedAttachmentContentType,
  isBlockedAttachmentSource,
} from '../utils';
import {createTaskMutex, createTaskSemaphore} from './mutex';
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
  ScopeBoundaryCheckInput,
  ScopeBoundaryEvaluation,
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

export interface BackgroundTaskStoreOptions {
  projectId: string;
  mode: 'full' | 'preview';
  services?: BackgroundTaskServices;
  onNavigateToField?: (target: NavigateToFieldTarget) => void;
}

let taskIdCounter = 0;
function nextTaskId(): string {
  taskIdCounter += 1;
  return `bgtask-${Date.now()}-${taskIdCounter}`;
}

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
  private readonly recordMutexes = new Map<
    string,
    ReturnType<typeof createTaskMutex>
  >();
  private readonly concurrencySemaphores = new Map<
    string,
    ReturnType<typeof createTaskSemaphore>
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

  constructor(options: BackgroundTaskStoreOptions) {
    this.projectId = options.projectId;
    this.mode = options.mode;
    this.services = options.services;
    this.onNavigateToField = options.onNavigateToField;
  }

  updateOptions(options: Partial<BackgroundTaskStoreOptions>): void {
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

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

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
      formLabel: task.config.formLabel,
      recordLabel: task.config.recordLabel,
      fieldLabel: task.config.fieldLabel,
      kind: task.config.kind,
      scope: task.scope,
      onLeaveScope: task.config.onLeaveScope,
      allowPromoteToNotebook: task.config.allowPromoteToNotebook ?? false,
      dedupeKey: task.config.dedupeKey,
      exclusiveKey: task.config.exclusiveKey,
      trayVisibility: task.config.trayVisibility ?? 'always',
      showAfterMs: task.config.showAfterMs ?? 0,
      status: task.status,
      progress: task.progress,
      meta: task.meta,
      controls: task.controls,
      error: task.error,
      degradedReason: task.degradedReason,
      createdAt: task.createdAt,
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
  // Per-record mutex & concurrency pools
  // ---------------------------------------------------------------------------

  private getRecordMutex(recordId: string) {
    let mutex = this.recordMutexes.get(recordId);
    if (!mutex) {
      mutex = createTaskMutex();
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
      sem = createTaskSemaphore(max);
      this.concurrencySemaphores.set(key, sem);
    }
    return sem;
  }

  // ---------------------------------------------------------------------------
  // Field mount tracking
  // ---------------------------------------------------------------------------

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
    // Wait for any in-flight detached write on this record
    const lease = await this.getRecordMutex(recordId)(() =>
      this.getCurrentLease(recordId)
    );

    // Hold a short barrier so detached ticks wait for registerFormSession
    if (!this.attachingBarriers.has(recordId)) {
      let resolve!: () => void;
      const promise = new Promise<void>(r => {
        resolve = r;
      });
      this.attachingBarriers.set(recordId, {promise, resolve});
    }

    return lease;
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

  registerFormSession(handle: FormSessionHandle): () => void {
    this.sessions.set(handle.recordId, handle);
    // Keep lease in sync while attached (cleared once no active tasks remain)
    const barrier = this.attachingBarriers.get(handle.recordId);
    if (barrier) {
      this.attachingBarriers.delete(handle.recordId);
      barrier.resolve();
    }

    this.emitChange();
    void this.notifyRecordEvent(handle.recordId, 'form:attached');

    return () => {
      // Only unregister if this handle is still the active one
      if (this.sessions.get(handle.recordId) !== handle) {
        return;
      }

      const hasActiveForRecord = this.hasActiveTasksForRecord(handle.recordId);
      if (hasActiveForRecord) {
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
      void this.notifyRecordEvent(handle.recordId, 'form:detached');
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

  hasActiveTasksForRecord(recordId: string): boolean {
    for (const task of this.tasks.values()) {
      if (
        task.config.recordId === recordId &&
        isActiveTaskStatus(task.status)
      ) {
        return true;
      }
    }
    return false;
  }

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

    const waitForAttachBarrierIfNeeded = async () => {
      const barrier = this.attachingBarriers.get(recordId);
      if (barrier) {
        // Guard with a short timeout so a cancelled navigation can never deadlock
        await Promise.race([
          barrier.promise,
          new Promise<void>(r => setTimeout(r, 2000)),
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

          // Read the latest stored data on the leased revision so sibling edits
          // (e.g. newly linked child records) are preserved.
          const current = await engine.form.getExistingFormData({
            recordId,
            revisionId,
          });

          const existingEntry: FormDataEntry = current.data[fieldId] ?? {};
          const nextData = updater(existingEntry.data as TData | undefined);
          const nextUpdate = {
            ...current.data,
            [fieldId]: {
              ...existingEntry,
              data: nextData,
            },
          };

          await engine.form.updateRevision({
            revisionId,
            recordId,
            update: nextUpdate,
            mode: lease.mode as AvpUpdateMode,
            updatedBy: lease.activeUser,
            bumpRevisionUpdatedAt: true,
            bumpRecordUpdatedAt: true,
          });
          lease.updatedAt = Date.now();
        });
      },

      storeAttachment: async ({
        blob,
        base64,
        contentType,
        type,
        fileFormat,
        updateData,
      }): Promise<string> => {
        if (!blob && !base64) {
          throw new Error('Either blob or base64 data must be provided');
        }

        const blocked =
          isBlockedAttachmentContentType(contentType) ||
          (blob !== undefined &&
            (await isBlockedAttachmentSource({
              blob,
              filename: `${type}.${fileFormat}`,
              format: fileFormat,
            })));
        if (blocked) {
          throw new Error(
            `Attachments of type ${contentType} are not allowed (SVG and HTML files cannot be uploaded).`
          );
        }

        await waitForAttachBarrierIfNeeded();

        return this.getRecordMutex(recordId)(async () => {
          const session = this.sessions.get(recordId);
          if (session) {
            const attachmentId = await session.addAttachment({
              fieldId,
              blob,
              base64,
              contentType,
              type,
              fileFormat,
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
          const attachmentService = this.services.attachmentEngine();
          const lease = await ensureDetachedLease();
          const revisionId = await ensureLeasedWorkingRevision(lease);

          const timestamp = new Date().toISOString();
          const filename = `${type === 'photo' ? 'photo' : 'file'}_${timestamp}.${fileFormat}`;
          const metadata = {
            attachmentDetails: {filename, contentType},
            recordContext: {
              recordId,
              revisionId,
              created: timestamp,
              createdBy: lease.activeUser,
            },
          };

          const attachmentResult = base64
            ? await attachmentService.storeAttachmentFromBase64({
                base64,
                metadata,
              })
            : await attachmentService.storeAttachmentFromBlob({
                blob: blob!,
                metadata,
              });

          const attachmentId = attachmentResult.identifier.id;

          const current = await engine.form.getExistingFormData({
            recordId,
            revisionId,
          });
          const existingEntry: FormDataEntry = current.data[fieldId] ?? {};
          const nextAttachments = [
            {
              attachmentId,
              filename: attachmentResult.metadata.filename,
              fileType: attachmentResult.metadata.contentType,
            },
            ...(existingEntry.attachments ?? []),
          ];
          const nextData = updateData
            ? updateData(existingEntry.data as TData | undefined, attachmentId)
            : existingEntry.data;

          const nextUpdate = {
            ...current.data,
            [fieldId]: {
              ...existingEntry,
              attachments: nextAttachments,
              data: nextData,
            },
          };

          await engine.form.updateRevision({
            revisionId,
            recordId,
            update: nextUpdate,
            mode: lease.mode as AvpUpdateMode,
            updatedBy: lease.activeUser,
            bumpRevisionUpdatedAt: true,
            bumpRecordUpdatedAt: true,
          });
          lease.updatedAt = Date.now();
          return attachmentId;
        });
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Task Registration & Execution
  // ---------------------------------------------------------------------------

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

    // Release detached lease if no active tasks remain for that record
    if (
      !this.sessions.has(task.config.recordId) &&
      !this.hasActiveTasksForRecord(task.config.recordId)
    ) {
      this.leases.delete(task.config.recordId);
    }

    task.resolveCompletion();
    this.emitChange();
  }

  // ---------------------------------------------------------------------------
  // Task Actions & Controls
  // ---------------------------------------------------------------------------

  async dispatchAction(taskId: string, actionId: string): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task) return;

    if (actionId === 'retry' && task.status === 'failed') {
      await this.retryTask(taskId);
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

  async stopTask(taskId: string): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task || !isActiveTaskStatus(task.status)) return;

    task.status = 'completing';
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

  async retryTask(taskId: string): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task || task.status !== 'failed') return;

    if (task.config.exclusiveKey) {
      const ownerId = this.exclusiveOwners.get(task.config.exclusiveKey);
      if (ownerId && ownerId !== task.id) {
        const owner = this.tasks.get(ownerId);
        if (owner && isActiveTaskStatus(owner.status)) {
          throw new Error(
            `Cannot retry: "${owner.config.label}" currently holds "${task.config.exclusiveKey}".`
          );
        }
      }
      this.exclusiveOwners.set(task.config.exclusiveKey, task.id);
    }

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

  promoteTaskScope(taskId: string, scope: BackgroundTaskScope): void {
    const task = this.tasks.get(taskId);
    if (!task || !isActiveTaskStatus(task.status)) return;
    task.scope = scope;
    task.updatedAt = Date.now();
    this.emitChange();
  }

  dismissTask(taskId: string): void {
    const task = this.tasks.get(taskId);
    if (!task || isActiveTaskStatus(task.status)) return;
    this.disposeTaskResources(task);
    this.tasks.delete(taskId);
    this.emitChange();
  }

  clearCompleted(): void {
    let changed = false;
    for (const [id, task] of this.tasks.entries()) {
      if (task.status === 'completed' || task.status === 'cancelled') {
        this.disposeTaskResources(task);
        this.tasks.delete(id);
        changed = true;
      }
    }
    if (changed) {
      this.emitChange();
    }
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

  async cancelTaskIds(taskIds: string[]): Promise<void> {
    await Promise.all(taskIds.map(id => this.cancelTask(id)));
  }

  // ---------------------------------------------------------------------------
  // App / Lifecycle Events & Navigation
  // ---------------------------------------------------------------------------

  async emitAppEvent(event: BackgroundAppEvent): Promise<void> {
    const calls: Array<Promise<void> | void> = [];
    for (const task of this.tasks.values()) {
      if (!isActiveTaskStatus(task.status)) continue;
      const set = task.appEventListeners.get(event);
      if (!set) continue;
      for (const handler of Array.from(set)) {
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

  private async notifyRecordEvent(
    recordId: string,
    event: 'form:attached' | 'form:detached'
  ): Promise<void> {
    const calls: Array<Promise<void> | void> = [];
    for (const task of this.tasks.values()) {
      if (task.config.recordId !== recordId || !isActiveTaskStatus(task.status))
        continue;
      const set = task.appEventListeners.get(event);
      if (!set) continue;
      for (const handler of Array.from(set)) {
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
    this.tasks.clear();
    this.sessions.clear();
    this.leases.clear();
    this.exclusiveOwners.clear();
    this.emitChange();
  }
}
