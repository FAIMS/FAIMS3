// SPDX-License-Identifier: Apache-2.0
import type {
  AvpUpdateMode,
  DataEngine,
  FormDataEntry,
  IAttachmentService,
} from '@faims3/data-model';
import type {ReactElement, ReactNode} from 'react';
import type {AddAttachmentInput} from '../storeFieldAttachment';

/**
 * How far the user can go before being asked what to do with a task.
 *
 * - `lineage`: the task's own record, and child or linked records opened from it.
 * - `notebook`: anywhere in the notebook. Tasks cannot outlive that.
 */
export type BackgroundTaskScope = 'lineage' | 'notebook';

/** Where a task is in its life. The last three are final, except that `failed` can be retried. */
export type BackgroundTaskStatus =
  | 'running'
  | 'paused'
  | 'completing'
  | 'completed'
  | 'failed'
  | 'cancelled';

/** Icons a task control can show, drawn by `renderTaskControlIcon`. */
export type TaskControlIcon = 'pause' | 'resume' | 'stop' | 'cancel' | 'retry';

/** A button shown for a task. `id` is what `dispatchAction` passes to its handlers. */
export interface TaskControlAction {
  id: string;
  label: string;
  icon?: TaskControlIcon;
  color?: 'inherit' | 'primary' | 'error' | 'warning';
  disabled?: boolean;
}

/** App events a task can listen for. */
export type BackgroundAppEvent = 'app:background' | 'app:foreground';

/** Host app services that let a task save while its form is closed. */
export interface BackgroundTaskServices {
  dataEngine: () => DataEngine;
  attachmentEngine: () => IAttachmentService;
  user: string;
}

/**
 * Live handle registered by `EditableFormManager` while a record is open on
 * screen. Routes task writes directly through TanStack Form state so they stay
 * consistent with the active working revision and user edits.
 */
export interface FormSessionHandle {
  recordId: string;
  mode: AvpUpdateMode;
  activeUser: string;
  getWorkingRevisionId: () => string;
  hasCreatedWorkingRevision: () => boolean;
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
 * background tasks targeting its record remain alive. Reuses one revision for
 * detached interval saves instead of creating a new revision per tick.
 */
export interface DetachedRecordLease {
  revisionId: string;
  mode: AvpUpdateMode;
  hasCreatedWorkingRevision: boolean;
  activeUser: string;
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

/** How serious an alert is. Sets its icon and color. */
export type TaskAlertSeverity = 'info' | 'success' | 'warning' | 'error';

/** A button on an alert. Choosing any button closes the alert. */
export interface TaskAlertAction {
  id: string;
  label: string;
  color?: 'inherit' | 'primary' | 'error' | 'warning';
  variant?: 'text' | 'outlined' | 'contained';
  /** Sent to the task through `dispatchAction`, e.g. 'stop' or 'retry' */
  taskAction?: string;
}

/** An alert for `TaskRunContext.alert` to show. */
export interface TaskAlertConfig {
  /** A new alert replaces the task's open alert with the same key */
  key?: string;
  severity: TaskAlertSeverity;
  title: string;
  message?: ReactNode;
  /** Defaults to a single OK button */
  actions?: TaskAlertAction[];
  /** Stay open once the task finishes. Otherwise it closes with the task. */
  outlivesTask?: boolean;
}

/** An open alert, for the UI. */
export interface TaskAlertSnapshot extends TaskAlertConfig {
  id: string;
  taskId: string;
  actions: TaskAlertAction[];
  /** Form and record that the task belongs to */
  source: string;
}

/** Everything a task's `run` function uses to save, report progress and take actions. */
export interface TaskRunContext<TMeta = unknown, TData = unknown> {
  signal: AbortSignal;
  field: TaskFieldAdapter<TData>;
  /** Sets a short live summary, e.g. "01:24" or "27 pts · ±5m" */
  reportProgress: (label: string) => void;
  updateMeta: (updater: (prev: TMeta) => TMeta) => void;
  /** The final statuses are left to the store, which sets them as `run` ends */
  setStatus: (status: 'running' | 'paused' | 'completing') => void;
  /** Says what is wrong with a task that is carrying on, or null once it is fixed */
  setProblem: (problem: string | null) => void;
  setControls: (controls: TaskControlAction[]) => void;
  /**
   * Marks that the task holds captured data which is not stored yet. If the
   * task then fails, leaving the notebook prompts instead of dropping it, so
   * `run` must be able to save that data when retried.
   */
  setHasUnsavedData: (hasUnsavedData: boolean) => void;
  /** Shows the user an alert, wherever they are in the notebook. */
  alert: (alert: TaskAlertConfig) => void;
  /**
   * Stops this task just as its Stop button does. Resolves once the task has
   * finished, so don't await it inside `run`.
   */
  stop: () => Promise<void>;
  onAction: (handler: (actionId: string) => void | Promise<void>) => () => void;
  onAppEvent: (
    event: BackgroundAppEvent,
    handler: () => void | Promise<void>
  ) => () => void;
}

/** What sort of work a task does, shown as a badge, e.g. 'GPS track'. */
export interface TaskTypeBadge {
  /** Short name of the type, not of the particular field */
  label: string;
  /** Small icon shown beside the label */
  icon?: ReactElement;
}

/** Describes a task to `registerTask`: whose it is, how far it may run, and its work. */
export interface BackgroundTaskConfig<TMeta = unknown, TData = unknown> {
  recordId: string;
  formId: string;
  fieldId: string;
  label: string;
  /** Tells this sort of task apart from others in the bar and drawer */
  typeBadge?: TaskTypeBadge;
  /** Name of the form the record belongs to, e.g. 'Site' */
  formLabel?: string;
  /**
   * The record's HRID, which is its raw ID if it doesn't have one. Only used
   * until the store learns of a newer one, through `setRecordLabel`.
   */
  recordLabel?: string;
  fieldLabel?: string;
  /** How far the user can go before being asked. They can widen it then. */
  scope: BackgroundTaskScope;
  /** Prevents duplicate active tasks for the same logical key */
  dedupeKey?: string;
  /** Mutual exclusion across fields/records (e.g. 'microphone') */
  exclusiveKey?: string;
  controls?: TaskControlAction[];
  initialMeta: TMeta;
  /**
   * Does the work, and resolves once everything is saved. It must end on a
   * 'stop' action, and when `signal` aborts.
   */
  run: (ctx: TaskRunContext<TMeta, TData>) => Promise<void>;
}

/** Read-only view of a task for the UI, rebuilt whenever the store changes. */
export interface BackgroundTaskSnapshot<TMeta = unknown> {
  id: string;
  recordId: string;
  formId: string;
  fieldId: string;
  label: string;
  typeBadge?: TaskTypeBadge;
  /** Name of the form the record belongs to, e.g. 'Site' */
  formLabel?: string;
  /** The record's HRID, which is its raw ID if it doesn't have one */
  recordLabel?: string;
  fieldLabel?: string;
  scope: BackgroundTaskScope;
  exclusiveKey?: string;
  status: BackgroundTaskStatus;
  /** Short live summary from `reportProgress` */
  progress?: string;
  meta: TMeta;
  controls: TaskControlAction[];
  /** Why the task failed */
  error?: string;
  /** What is wrong with a task that is still running or paused */
  problem?: string;
  createdAt: number;
  /** When the record's first task began, to help name a record with no HRID */
  recordFirstTaskAt?: number;
  /** The task holds captured data that is not stored yet */
  hasUnsavedData: boolean;
  isRecordAttached: boolean;
}

/** Where the user is heading, for `findCrossedTasks`. */
export interface TaskDestination {
  /** Target record ID if navigating to a record edit route, otherwise null/undefined */
  nextRecordId?: string | null;
  /** Ancestor record IDs present in the destination's navigation lineage */
  nextLineageRecordIds?: string[];
  /** True when navigating outside the active notebook */
  leavingNotebook?: boolean;
}

/** The field to open when the user picks "Go to field" and its form is closed. */
export interface NavigateToFieldTarget {
  recordId: string;
  formId: string;
  fieldId: string;
}

/** Whether a task has yet to finish, including while paused. */
export function isActiveTaskStatus(status: BackgroundTaskStatus): boolean {
  return status === 'running' || status === 'paused' || status === 'completing';
}
