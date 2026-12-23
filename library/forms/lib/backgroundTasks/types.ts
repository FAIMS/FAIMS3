// SPDX-License-Identifier: Apache-2.0
import type {
  AvpUpdateMode,
  DataEngine,
  FormDataEntry,
  IAttachmentService,
} from '@faims3/data-model';
import type {ReactElement, ReactNode} from 'react';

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

/** Where a task is in its life. The last three are final, except that `failed` can be retried. */
export type BackgroundTaskStatus =
  | 'queued'
  | 'running'
  | 'paused'
  | 'degraded'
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

/** What the bar and drawer show about how a task is going. */
export interface TaskProgress {
  mode: 'determinate' | 'indeterminate';
  /** 0..100 when mode === 'determinate' */
  value?: number;
  /** Short live summary, e.g. "01:24" or "27 pts · ±5m" */
  label?: string;
}

/** App and form events a task can listen for. */
export type BackgroundAppEvent =
  | 'app:background'
  | 'app:foreground'
  | 'form:attached'
  | 'form:detached'
  | 'notebook:removed';

/** Host app services that let a task save while its form is closed. */
export interface BackgroundTaskServices {
  dataEngine: () => DataEngine;
  attachmentEngine: () => IAttachmentService;
  platform: 'ios' | 'android' | 'web';
  user: string;
}

/** A file to attach to a field, given as either `blob` or `base64`. */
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

/** How serious an alert is. Sets its icon and color. */
export type TaskAlertSeverity = 'info' | 'success' | 'warning' | 'error';

/** A button on an alert. Choosing any button closes the alert. */
export interface TaskAlertAction {
  /** Given back in the alert's response */
  id: string;
  label: string;
  color?: 'inherit' | 'primary' | 'error' | 'warning';
  variant?: 'text' | 'outlined' | 'contained';
  /** Sent to the task through `dispatchAction`, e.g. 'stop' or 'retry' */
  taskAction?: string;
  /** Called when chosen, before any `taskAction` */
  onSelect?: () => void | Promise<void>;
}

/** What `display.render` is given to draw an alert and answer it. */
export interface TaskAlertRenderProps {
  alert: TaskAlertSnapshot;
  onAction: (actionId: string) => void;
  onDismiss: () => void;
}

/** Changes to how an alert is shown. */
export interface TaskAlertDisplay {
  /** Replaces the severity's icon, or removes it if null */
  icon?: ReactNode;
  maxWidth?: 'xs' | 'sm' | 'md';
  /** Hide the form and record that the task belongs to */
  hideSource?: boolean;
  /** Draws the whole alert in place of the standard dialog */
  render?: (props: TaskAlertRenderProps) => ReactNode;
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
  /**
   * Allow closing with Escape or a tap outside. Off by default, so that an
   * alert is not lost to a stray tap.
   */
  dismissible?: boolean;
  /** Stay open once the task finishes. Otherwise it closes with the task. */
  outlivesTask?: boolean;
  display?: TaskAlertDisplay;
}

/**
 * How an alert ended: a button was chosen, the user dismissed it, or it was
 * withdrawn (replaced, or its task finished) before the user answered.
 */
export type TaskAlertResponse =
  | {type: 'action'; actionId: string}
  | {type: 'dismissed'}
  | {type: 'withdrawn'};

/** An open alert, for the UI. */
export interface TaskAlertSnapshot extends Omit<TaskAlertConfig, 'actions'> {
  id: string;
  taskId: string;
  actions: TaskAlertAction[];
  /** Form and record that the task belongs to */
  source: string;
}

/** Everything a task's `run` function uses to save, report progress and take actions. */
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
  /**
   * Shows the user an alert, wherever they are in the notebook. Resolves with
   * their response, and never rejects. Don't await it if the task should carry
   * on in the meantime.
   */
  alert: (alert: TaskAlertConfig) => Promise<TaskAlertResponse>;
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
  isRecordAttached: () => boolean;
}

/** When the global bar shows a task. Failed tasks always show unless `hidden`. */
export type TaskTrayVisibility =
  | 'always'
  | 'when-detached'
  | 'on-error'
  | 'hidden';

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
  sectionId?: string;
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
  controls?: TaskControlAction[];
  initialMeta: TMeta;
  /** Cleanup called once, when the task is cancelled, dismissed or cleared */
  onDispose?: (meta: TMeta) => void;
  /** Graceful stop-and-commit hook called when stopping a continuous task */
  onStop?: (ctx: TaskRunContext<TMeta, TData>) => Promise<void> | void;
  /** Optional cancel cleanup hook */
  onCancel?: (ctx: TaskRunContext<TMeta, TData>) => Promise<void> | void;
  run: (ctx: TaskRunContext<TMeta, TData>) => Promise<void>;
}

/** Read-only view of a task for the UI, rebuilt whenever the store changes. */
export interface BackgroundTaskSnapshot<TMeta = unknown> {
  id: string;
  recordId: string;
  formId: string;
  fieldId: string;
  sectionId?: string;
  label: string;
  typeBadge?: TaskTypeBadge;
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
  status: BackgroundTaskStatus;
  progress?: TaskProgress;
  meta: TMeta;
  controls: TaskControlAction[];
  error?: string;
  degradedReason?: string | null;
  createdAt: number;
  /** When the record's first task began, to help name a record with no HRID */
  recordFirstTaskAt?: number;
  updatedAt: number;
  completedAt?: number;
  /** The task holds captured data that is not stored yet */
  hasUnsavedData: boolean;
  isRecordAttached: boolean;
  isFieldMounted: boolean;
}

/** Where the user is heading, for `evaluateScopeBoundary`. */
export interface ScopeBoundaryCheckInput {
  /** Target record ID if navigating to a record edit route, otherwise null/undefined */
  nextRecordId?: string | null;
  /** Ancestor record IDs present in the destination's navigation lineage */
  nextLineageRecordIds?: string[];
  /** True when navigating outside the active notebook */
  leavingNotebook?: boolean;
}

/** Tasks a navigation would affect: all of them, then grouped by exit policy. */
export interface ScopeBoundaryEvaluation {
  crossingTasks: BackgroundTaskSnapshot[];
  flushTasks: BackgroundTaskSnapshot[];
  confirmTasks: BackgroundTaskSnapshot[];
  stopAndCommitTasks: BackgroundTaskSnapshot[];
  blockTasks: BackgroundTaskSnapshot[];
  cancelTasks: BackgroundTaskSnapshot[];
}

/** The field to open when the user picks "Go to field" and its form is closed. */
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

/** Where a task came from, in parts so that each can be cut short separately. */
export interface TaskOrigin {
  formLabel?: string;
  recordName?: string;
}

/** Form and record on one line, e.g. 'Site · 1234' */
export function describeTaskOrigin({
  formLabel,
  recordName,
}: TaskOrigin): string {
  return [formLabel, recordName].filter(Boolean).join(' · ');
}

/**
 * One task's origin on one line. To list several tasks, use `getTaskOrigins`,
 * which also keeps their records apart.
 */
export function describeTaskRecord(task: TaskRecordFields): string {
  return describeTaskOrigin({
    formLabel: task.formLabel,
    recordName: getTaskRecordName(task),
  });
}

/** Enough of a record ID to tell it from others, without its 'rec-' prefix. */
function shortRecordId(recordId: string): string {
  return recordId.replace(/^rec-/, '').slice(0, 6);
}

/** Counts how many of the given records read the same as each other. */
function countOrigins(origins: Iterable<TaskOrigin>): Map<string, number> {
  const uses = new Map<string, number>();
  for (const origin of origins) {
    const text = describeTaskOrigin(origin);
    uses.set(text, (uses.get(text) ?? 0) + 1);
  }
  return uses;
}

/**
 * The origin of each listed task, by record ID. Records that would read the
 * same, such as two of one form with no HRID yet, are told apart by when they
 * began. If that is the same too, they also get the start of their IDs.
 */
export function getTaskOrigins(
  tasks: Array<
    TaskRecordFields &
      Pick<BackgroundTaskSnapshot, 'createdAt' | 'recordFirstTaskAt'>
  >
): Map<string, TaskOrigin> {
  const byRecord = new Map(tasks.map(task => [task.recordId, task]));
  const origins = new Map<string, TaskOrigin>();
  for (const [recordId, task] of byRecord) {
    origins.set(recordId, {
      formLabel: task.formLabel,
      recordName: getTaskRecordName(task),
    });
  }

  const startTimes = new Map<string, string>();
  const uses = countOrigins(origins.values());
  for (const [recordId, origin] of origins) {
    if (uses.get(describeTaskOrigin(origin)) === 1) continue;
    const {recordFirstTaskAt, createdAt} = byRecord.get(recordId)!;
    const time = new Date(recordFirstTaskAt ?? createdAt).toLocaleTimeString(
      [],
      {hour: 'numeric', minute: '2-digit'}
    );
    const name = origin.recordName ?? 'Unnamed';
    startTimes.set(recordId, `${name} (started ${time}`);
    origins.set(recordId, {...origin, recordName: `${name} (started ${time})`});
  }

  const usesWithTime = countOrigins(origins.values());
  for (const [recordId, origin] of origins) {
    if (usesWithTime.get(describeTaskOrigin(origin)) === 1) continue;
    origins.set(recordId, {
      ...origin,
      recordName: `${startTimes.get(recordId)}, #${shortRecordId(recordId)})`,
    });
  }
  return origins;
}

/** Whether a task has yet to finish, including while queued or paused. */
export function isActiveTaskStatus(status: BackgroundTaskStatus): boolean {
  return (
    status === 'queued' ||
    status === 'running' ||
    status === 'paused' ||
    status === 'degraded' ||
    status === 'completing'
  );
}
