// SPDX-License-Identifier: Apache-2.0
/** @file How the form and record that a task belongs to are named on screen. */
import type {BackgroundTaskSnapshot} from './types';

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
