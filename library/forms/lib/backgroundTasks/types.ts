// SPDX-License-Identifier: Apache-2.0
import type {
  AvpUpdateMode,
  DataEngine,
  FormDataEntry,
  IAttachmentService,
} from '@faims3/data-model';

/**
 * How far the user may navigate before crossing a task's lifecycle boundary.
 *
 * - `field`: Bound to the mounted field instance.
 * - `record`: Survives section swaps and visibility hides within one record.
 * - `lineage`: Survives navigating into child/linked records while the task's
 *   owning record remains current or in `navigationContext.lineage`.
 * - `notebook`: Survives anywhere within the same notebook (`projectId`).
 */
export type BackgroundTaskScope = 'field' | 'record' | 'lineage' | 'notebook';

/**
 * Finite tasks run to completion on their own (e.g. photo/file writes);
 * continuous tasks run until stopped by the user or a boundary event (e.g.
 * audio recording, GPS track logging).
 */
export type BackgroundTaskKind = 'finite' | 'continuous';

/**
 * Action taken when user navigation crosses a task's scope boundary.
 */
export type ScopeExitPolicy =
  | 'flush'
  | 'confirm'
  | 'stop-and-commit'
  | 'block'
  | 'cancel';

export type BackgroundTaskStatus =
  | 'queued'
  | 'running'
  | 'paused'
  | 'degraded'
  | 'completing'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type TaskControlIcon = 'pause' | 'resume' | 'stop' | 'cancel' | 'retry';

export interface TaskControlAction {
  id: string;
  label: string;
  icon?: TaskControlIcon;
  color?: 'inherit' | 'primary' | 'error' | 'warning';
  disabled?: boolean;
}

export interface TaskProgress {
  mode: 'determinate' | 'indeterminate';
  /** 0..100 when mode === 'determinate' */
  value?: number;
  /** Short live summary, e.g. "01:24" or "27 pts · ±5m" */
  label?: string;
}

export type BackgroundAppEvent =
  | 'app:background'
  | 'app:foreground'
  | 'form:attached'
  | 'form:detached'
  | 'notebook:removed'
  | 'auth:logout';

export interface BackgroundTaskServices {
  dataEngine: () => DataEngine;
  attachmentEngine: () => IAttachmentService;
  platform: 'ios' | 'android' | 'web';
  user: string;
}

export interface AddAttachmentInput {
  blob?: Blob;
  base64?: string;
  contentType: string;
  type: 'photo' | 'file';
  fileFormat: string;
}

/**
 * Live handle registered by `EditableFormManager` while a record is open on
 * screen. Routes task writes directly through TanStack Form state so they stay
 * consistent with the active working revision and user edits.
 */
export interface FormSessionHandle {
  projectId: string;
  recordId: string;
  formId: string;
  mode: AvpUpdateMode;
  activeUser: string;
  getWorkingRevisionId: () => string;
  hasCreatedWorkingRevision: () => boolean;
  ensureWorkingRevision: () => Promise<string>;
  getFieldEntry: (fieldId: string) => FormDataEntry | undefined;
  updateFieldData: (
    fieldId: string,
    updater: (prev: unknown) => unknown
  ) => void;
  addAttachment: (
    params: AddAttachmentInput & {fieldId: string}
  ) => Promise<string>;
  flushSave: () => Promise<void>;
  /** Switch section and scroll to a field within this mounted form */
  navigateToField?: (fieldId: string) => void;
}

/**
 * Working revision lease retained when `EditableFormManager` unmounts while
 * background tasks targeting `recordId` remain alive. Reuses one revision for
 * detached interval saves instead of creating a new revision per tick.
 */
export interface DetachedRecordLease {
  projectId: string;
  recordId: string;
  formId: string;
  revisionId: string;
  mode: AvpUpdateMode;
  hasCreatedWorkingRevision: boolean;
  activeUser: string;
  updatedAt: number;
}

/**
 * Dual-path writer given to task runners. Automatically routes mutations to
 * TanStack Form when the target record is mounted, or to a serialized
 * `DataEngine` revision writer when the record is detached.
 */
export interface TaskFieldAdapter<TData = unknown> {
  readData: () => Promise<TData | undefined>;
  updateData: (
    updater: (prev: TData | undefined) => TData,
    opts?: {commit?: 'debounced' | 'immediate'}
  ) => Promise<void>;
  storeAttachment: (
    params: AddAttachmentInput & {
      /** Atomically update `field.data` alongside `field.attachments` */
      updateData?: (prev: TData | undefined, attachmentId: string) => TData;
    }
  ) => Promise<string>;
}

export interface TaskRunContext<TMeta = unknown, TData = unknown> {
  taskId: string;
  recordId: string;
  formId: string;
  fieldId: string;
  signal: AbortSignal;
  field: TaskFieldAdapter<TData>;
  services: BackgroundTaskServices;
  reportProgress: (progress: TaskProgress | undefined) => void;
  updateMeta: (updater: (prev: TMeta) => TMeta) => void;
  getMeta: () => TMeta;
  setStatus: (status: BackgroundTaskStatus) => void;
  setDegraded: (reason: string | null) => void;
  setControls: (controls: TaskControlAction[]) => void;
  /**
   * Marks that the task holds captured data which is not stored yet. If the
   * task then fails, leaving the notebook prompts instead of dropping it, so
   * `run` must be able to save that data when retried.
   */
  setHasUnsavedData: (hasUnsavedData: boolean) => void;
  onAction: (handler: (actionId: string) => void | Promise<void>) => () => void;
  onAppEvent: (
    event: BackgroundAppEvent,
    handler: () => void | Promise<void>
  ) => () => void;
  isRecordAttached: () => boolean;
}

export type TaskTrayVisibility =
  | 'always'
  | 'when-detached'
  | 'on-error'
  | 'hidden';

export interface BackgroundTaskConfig<TMeta = unknown, TData = unknown> {
  recordId: string;
  formId: string;
  fieldId: string;
  sectionId?: string;
  label: string;
  /** Name of the form the record belongs to, e.g. 'Site' */
  formLabel?: string;
  /** The record's HRID, which is its raw ID if it doesn't have one */
  recordLabel?: string;
  fieldLabel?: string;
  kind: BackgroundTaskKind;
  scope: BackgroundTaskScope;
  onLeaveScope: ScopeExitPolicy;
  allowPromoteToNotebook?: boolean;
  /** Prevents duplicate active tasks for the same logical key */
  dedupeKey?: string;
  /** Mutual exclusion across fields/records (e.g. 'microphone') */
  exclusiveKey?: string;
  conflictPolicy?: 'reject' | 'replace';
  /** Shared bounded concurrency pool (e.g. parallel attachment saves) */
  concurrencyGroup?: {key: string; max: number};
  trayVisibility?: TaskTrayVisibility;
  /** Delay before showing a finite task in the global bar */
  showAfterMs?: number;
  controls?: TaskControlAction[];
  initialMeta: TMeta;
  /** Cleanup called when the task is dismissed or replaced */
  onDispose?: (meta: TMeta) => void;
  /** Graceful stop-and-commit hook called when stopping a continuous task */
  onStop?: (ctx: TaskRunContext<TMeta, TData>) => Promise<void> | void;
  /** Optional cancel cleanup hook */
  onCancel?: (ctx: TaskRunContext<TMeta, TData>) => Promise<void> | void;
  run: (ctx: TaskRunContext<TMeta, TData>) => Promise<void>;
}

export interface BackgroundTaskSnapshot<TMeta = unknown> {
  id: string;
  recordId: string;
  formId: string;
  fieldId: string;
  sectionId?: string;
  label: string;
  /** Name of the form the record belongs to, e.g. 'Site' */
  formLabel?: string;
  /** The record's HRID, which is its raw ID if it doesn't have one */
  recordLabel?: string;
  fieldLabel?: string;
  kind: BackgroundTaskKind;
  scope: BackgroundTaskScope;
  onLeaveScope: ScopeExitPolicy;
  allowPromoteToNotebook: boolean;
  dedupeKey?: string;
  exclusiveKey?: string;
  trayVisibility: TaskTrayVisibility;
  showAfterMs: number;
  status: BackgroundTaskStatus;
  progress?: TaskProgress;
  meta: TMeta;
  controls: TaskControlAction[];
  error?: string;
  degradedReason?: string | null;
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
  /** The task holds captured data that is not stored yet */
  hasUnsavedData: boolean;
  isRecordAttached: boolean;
  isFieldMounted: boolean;
}

export interface ScopeBoundaryCheckInput {
  /** Target record ID if navigating to a record edit route, otherwise null/undefined */
  nextRecordId?: string | null;
  /** Ancestor record IDs present in the destination's navigation lineage */
  nextLineageRecordIds?: string[];
  /** True when navigating outside the active notebook */
  leavingNotebook?: boolean;
}

export interface ScopeBoundaryEvaluation {
  crossingTasks: BackgroundTaskSnapshot[];
  flushTasks: BackgroundTaskSnapshot[];
  confirmTasks: BackgroundTaskSnapshot[];
  stopAndCommitTasks: BackgroundTaskSnapshot[];
  blockTasks: BackgroundTaskSnapshot[];
  cancelTasks: BackgroundTaskSnapshot[];
}

export interface NavigateToFieldTarget {
  recordId: string;
  formId: string;
  fieldId: string;
  sectionId?: string;
}

type TaskRecordFields = Pick<
  BackgroundTaskSnapshot,
  'recordId' | 'recordLabel' | 'formLabel'
>;

/**
 * The record's name to show beside its form. Undefined if it has no HRID, as
 * the form name alone says more than a raw ID does. The ID is still returned
 * if there is no form name either.
 */
export function getTaskRecordName(task: TaskRecordFields): string | undefined {
  if (task.recordLabel && task.recordLabel !== task.recordId) {
    return task.recordLabel;
  }
  return task.formLabel ? undefined : task.recordId;
}

/** Form and record on one line, e.g. 'Site · 1234' */
export function describeTaskRecord(task: TaskRecordFields): string {
  return [task.formLabel, getTaskRecordName(task)].filter(Boolean).join(' · ');
}

export function isActiveTaskStatus(status: BackgroundTaskStatus): boolean {
  return (
    status === 'queued' ||
    status === 'running' ||
    status === 'paused' ||
    status === 'degraded' ||
    status === 'completing'
  );
}
