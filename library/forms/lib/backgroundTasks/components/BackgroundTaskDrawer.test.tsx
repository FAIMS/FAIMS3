// SPDX-License-Identifier: Apache-2.0
import '@testing-library/jest-dom/vitest';
import {cleanup, render, screen, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import type {BackgroundTaskSnapshot} from '../types';
import {BackgroundTaskDrawer} from './BackgroundTaskDrawer';

function snapshot(
  overrides: Partial<BackgroundTaskSnapshot> = {}
): BackgroundTaskSnapshot {
  return {
    id: 'task',
    recordId: 'rec-1',
    formId: 'site',
    formLabel: 'Site',
    recordLabel: 'S-1',
    fieldId: 'field',
    label: 'Task',
    kind: 'continuous',
    scope: 'notebook',
    onLeaveScope: 'confirm',
    allowPromoteToNotebook: true,
    trayVisibility: 'always',
    status: 'running',
    meta: {},
    controls: [],
    createdAt: 0,
    updatedAt: 0,
    hasUnsavedData: false,
    isRecordAttached: true,
    isFieldMounted: true,
    ...overrides,
  };
}

function renderDrawer(...tasks: Array<Partial<BackgroundTaskSnapshot>>) {
  render(
    <BackgroundTaskDrawer
      open
      onClose={() => {}}
      tasks={tasks.map((task, i) => snapshot({id: `task-${i}`, ...task}))}
    />
  );
  return tasks.map((_, i) => screen.getByTestId(`bg-task-item-task-${i}`));
}

const indeterminate = (label?: string) =>
  ({mode: 'indeterminate', label}) as const;

describe('BackgroundTaskDrawer', () => {
  it.each([
    ['queued', 'Waiting'],
    ['running', 'Running'],
    ['paused', 'Paused'],
    ['degraded', 'Needs attention'],
    ['completed', 'Saved'],
    ['failed', 'Failed'],
    ['cancelled', 'Discarded'],
  ] as const)(
    'gives a %s continuous task a status and no progress bar',
    (status, text) => {
      const [item] = renderDrawer({status, progress: indeterminate('12 pts')});
      expect(within(item).getByText(text)).toBeVisible();
      expect(within(item).queryByRole('progressbar')).toBeNull();
    }
  );

  it('shows a moving bar, and what it is for, only while work is finishing', () => {
    const [saving, silent, finite] = renderDrawer(
      {status: 'completing', progress: indeterminate('Saving audio…')},
      {status: 'completing'},
      {kind: 'finite', progress: indeterminate('Uploading')}
    );
    for (const [item, text] of [
      [saving, 'Saving audio…'],
      [silent, 'Saving…'],
      [finite, 'Uploading'],
    ] as const) {
      expect(within(item).getByText(text)).toBeVisible();
      const bar = within(item).getByRole('progressbar', {
        name: `Task: ${text}`,
      });
      expect(bar).not.toHaveAttribute('aria-valuenow');
    }
  });

  it('shows a percentage when a value is known, whatever the kind of task', () => {
    const [item] = renderDrawer({
      progress: {mode: 'determinate', value: 40, label: 'Track'},
    });
    expect(within(item).getByText('40%')).toBeVisible();
    expect(within(item).getByRole('progressbar')).toHaveAttribute(
      'aria-valuenow',
      '40'
    );
  });

  it('shows the type of each task, if it has one', () => {
    const [audio, gps, untyped] = renderDrawer(
      {typeBadge: {label: 'Audio', icon: <svg data-testid="mic" />}},
      {typeBadge: {label: 'GPS track'}},
      {}
    );
    expect(within(audio).getByText('Audio')).toBeVisible();
    expect(within(audio).getByTestId('mic')).toBeInTheDocument();
    expect(within(gps).getByText('GPS track')).toBeVisible();
    expect(within(untyped).getByText('Running')).toBeVisible();
  });

  it('offers to stop all only when more than one task can be stopped', () => {
    const controls = [{id: 'stop', label: 'Stop & Save'}];
    const stopAll = () => screen.queryByRole('button', {name: /save all/});

    renderDrawer(
      {controls},
      {status: 'completing'},
      {kind: 'finite'},
      {status: 'completed'}
    );
    expect(stopAll()).toBeNull();
    cleanup();

    renderDrawer({controls}, {controls, status: 'paused'});
    expect(stopAll()).toBeVisible();
  });

  it('names a single record on its tasks, without a heading', () => {
    const [item] = renderDrawer({}, {});
    expect(screen.queryByRole('group')).toBeNull();
    expect(within(item).getByText('Site')).toBeVisible();
    expect(within(item).getByText('S-1')).toBeVisible();
  });

  it('groups tasks by record, telling apart records that read the same', () => {
    const at = (hour: number, minute: number) =>
      new Date(2026, 0, 1, hour, minute).getTime();
    const time = (ms: number) =>
      new Date(ms).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'});
    const unnamed = (recordId: string, createdAt: number) => ({
      recordId,
      recordLabel: recordId,
      createdAt,
    });
    renderDrawer(
      {recordId: 'rec-1', recordLabel: 'S-1'},
      // The record's first task has gone from the list, but still names it
      {...unnamed('rec-aaaaaaaa', at(17, 30)), recordFirstTaskAt: at(17, 21)},
      {recordId: 'rec-1', recordLabel: 'S-1'},
      unnamed('rec-bbbbbbbb', at(17, 40)),
      unnamed('rec-cccccccc', at(17, 40))
    );
    const groups = screen.getAllByRole('group');
    expect(
      groups.map(g => within(g).getByRole('heading', {level: 3}).textContent)
    ).toEqual([
      'Site · S-1',
      `Site · Unnamed (started ${time(at(17, 21))})`,
      `Site · Unnamed (started ${time(at(17, 40))}, #bbbbbb)`,
      `Site · Unnamed (started ${time(at(17, 40))}, #cccccc)`,
    ]);
    expect(
      within(groups[0]).getAllByRole('button', {name: 'Go to field'})
    ).toHaveLength(2);
  });
});
