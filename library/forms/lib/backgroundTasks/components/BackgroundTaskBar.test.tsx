// SPDX-License-Identifier: Apache-2.0
import '@testing-library/jest-dom/vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {BackgroundTaskProvider} from '../context';
import {BackgroundTaskBar} from './BackgroundTaskBar';
import {ScopeBoundaryDialog} from './ScopeBoundaryDialog';
import {TaskAlertHost} from './TaskAlertHost';
import {BackgroundTaskStore} from '../store';
import type {
  BackgroundTaskConfig,
  FormSessionHandle,
  TaskRunContext,
} from '../types';

describe('BackgroundTaskBar & BackgroundTaskDrawer', () => {
  it('renders active continuous task telemetry, quick actions, and drawer Go to field navigation', async () => {
    const onNavigate = vi.fn();
    const actionSpy = vi.fn();
    const store = new BackgroundTaskStore({
      onNavigateToField: onNavigate,
    });

    store.registerTask({
      recordId: 'rec-parent',
      formId: 'Survey',
      fieldId: 'interview_audio',
      label: 'Interview Audio',
      recordLabel: 'Site 42',
      fieldLabel: 'Interview Audio',
      scope: 'lineage',
      controls: [
        {id: 'pause', label: 'Pause', icon: 'pause'},
        {id: 'stop', label: 'Stop & Save', icon: 'stop', color: 'error'},
      ],
      initialMeta: {},
      run: async ctx => {
        ctx.reportProgress('Recording · 0:15');
        await new Promise<void>(resolve => {
          ctx.onAction(actionId => {
            actionSpy(actionId);
            if (actionId === 'stop') resolve();
          });
        });
      },
    });

    render(
      <BackgroundTaskProvider projectId="proj-1" store={store}>
        <BackgroundTaskBar />
      </BackgroundTaskProvider>
    );

    expect(screen.getByTestId('background-task-bar')).toBeInTheDocument();
    expect(screen.getByText('Interview Audio')).toBeInTheDocument();
    expect(screen.getByText('Recording · 0:15')).toBeInTheDocument();

    // Pause action from the top bar
    fireEvent.click(
      screen.getByRole('button', {name: 'Pause Interview Audio'})
    );
    expect(actionSpy).toHaveBeenCalledWith('pause');

    // Open drawer by clicking the summary region
    fireEvent.click(screen.getByText('Interview Audio'));
    expect(await screen.findByText('Background Tasks (1)')).toBeInTheDocument();
    // The field name matches the title, so only the record is listed under it
    expect(screen.queryByText(/Site 42 · Interview Audio/)).toBeNull();

    // Go to field jumps straight back to the owning record & field and closes the drawer
    fireEvent.click(screen.getByRole('button', {name: 'Go to field'}));
    expect(onNavigate).toHaveBeenCalledWith(
      expect.objectContaining({
        recordId: 'rec-parent',
        formId: 'Survey',
        fieldId: 'interview_audio',
      })
    );

    // Stop finishes the task and hides the bar once no active/failed tasks remain
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Stop & Save Interview Audio',
          hidden: true,
        })
      );
    });

    await waitFor(() => {
      expect(
        screen.queryByTestId('background-task-bar')
      ).not.toBeInTheDocument();
    });
  });

  it('shows +N more chip when multiple tasks are active', () => {
    const store = new BackgroundTaskStore();
    const never = () => new Promise<void>(() => undefined);

    store.registerTask({
      recordId: 'rec-1',
      formId: 'Survey',
      fieldId: 'audio',
      label: 'Audio',
      scope: 'lineage',
      initialMeta: {},
      run: never,
    });
    store.registerTask({
      recordId: 'rec-1',
      formId: 'Survey',
      fieldId: 'gps',
      label: 'GPS Track',
      scope: 'lineage',
      initialMeta: {},
      run: never,
    });

    render(
      <BackgroundTaskProvider projectId="proj-1" store={store}>
        <BackgroundTaskBar />
      </BackgroundTaskProvider>
    );

    expect(screen.getByRole('img', {name: '1 more'})).toBeInTheDocument();
    store.disposeAll();
  });

  it('names the form each task belongs to, and hides raw record IDs', async () => {
    const store = new BackgroundTaskStore();
    const register = (recordId: string, form: string, recordLabel: string) =>
      store.registerTask({
        recordId,
        formId: `${form}-id`,
        fieldId: 'gps',
        label: `${form} track`,
        formLabel: form,
        recordLabel,
        scope: 'lineage',
        initialMeta: {},
        run: () => new Promise<void>(() => undefined),
      });
    const siteTask = register('rec-1', 'Site', '1234');
    // No HRID, so the label is the record's own ID
    const surveyTask = register('rec-2', 'Survey', 'rec-2');

    render(
      <BackgroundTaskProvider projectId="p" store={store}>
        <BackgroundTaskBar />
      </BackgroundTaskProvider>
    );
    fireEvent.click(screen.getByLabelText('Open background tasks drawer'));
    await screen.findByText('Background Tasks (2)');

    const site = screen.getByRole('group', {name: 'Site · 1234'});
    expect(
      within(site).getByTestId(`bg-task-item-${siteTask}`)
    ).toBeInTheDocument();
    const survey = screen.getByRole('group', {name: 'Survey'});
    expect(
      within(survey).getByTestId(`bg-task-item-${surveyTask}`)
    ).toBeInTheDocument();
    expect(screen.queryByText(/rec-2/)).toBeNull();
    store.disposeAll();
  });

  /** Renders the bar with a task that runs until it is stopped. */
  function renderBar(
    config: Partial<BackgroundTaskConfig> = {},
    onStart: (ctx: TaskRunContext) => void = () => {}
  ) {
    const store = new BackgroundTaskStore();
    const register = (extra: Partial<BackgroundTaskConfig> = {}) => {
      let ctx!: TaskRunContext;
      const id = store.registerTask({
        recordId: 'rec-1',
        formId: 'site',
        formLabel: 'Site',
        recordLabel: 'S-1',
        fieldId: 'field',
        label: 'Task',
        scope: 'notebook',
        initialMeta: {},
        ...config,
        ...extra,
        run: c => {
          ctx = c;
          onStart(c);
          return new Promise<void>(() => undefined);
        },
      });
      return {id, ctx};
    };
    const first = register();
    render(
      <BackgroundTaskProvider projectId="p" store={store}>
        <BackgroundTaskBar />
      </BackgroundTaskProvider>
    );
    return {
      store,
      register,
      ...first,
      bar: screen.getByTestId('background-task-bar'),
    };
  }

  it('shows the type as an icon with a name, or as text if it has no icon', () => {
    const {bar, store} = renderBar({
      typeBadge: {label: 'Audio', icon: <svg data-testid="mic" />},
    });
    const badge = within(bar).getByRole('img', {name: 'Audio'});
    expect(within(badge).getByTestId('mic')).toBeInTheDocument();

    act(() => {
      void store.disposeAll();
    });
    cleanup();
    const noIcon = renderBar({typeBadge: {label: 'Audio'}});
    expect(within(noIcon.bar).getByText('Audio')).toBeVisible();
  });

  it('names the state of a task that reports nothing, or has a problem', () => {
    const {bar, ctx} = renderBar();
    expect(within(bar).getByRole('img', {name: 'Running'})).toBeVisible();
    expect(bar).toHaveTextContent('Running');

    act(() => {
      ctx.reportProgress('12 pts');
      ctx.setProblem('No GPS signal');
    });
    expect(
      within(bar).getByRole('img', {name: 'Needs attention'})
    ).toBeVisible();
    expect(bar).toHaveTextContent('No GPS signal');
    expect(within(bar).queryByRole('progressbar')).toBeNull();
  });

  it('says that a stopped recording is saving, without its old time or buttons', () => {
    const {bar, store, id} = renderBar(
      {controls: [{id: 'stop', label: 'Stop'}]},
      ctx => ctx.reportProgress('0:15')
    );
    expect(bar).toHaveTextContent('0:15');

    act(() => {
      void store.stopTask(id);
    });
    expect(bar).toHaveTextContent('Saving…');
    expect(bar).not.toHaveTextContent('0:15');
    expect(within(bar).queryByRole('button', {name: /Stop/})).toBeNull();
  });

  it('keeps showing a problem while paused, and puts it before other tasks', () => {
    const {bar, ctx, register} = renderBar({label: 'Track'});
    register({label: 'Newer'});
    act(() => {
      ctx.setProblem('Auto-save delayed');
      ctx.setStatus('paused');
    });
    expect(within(bar).getByRole('img', {name: 'Paused'})).toBeVisible();
    expect(bar).toHaveTextContent('Track');
    expect(bar).toHaveTextContent('Auto-save delayed');

    act(() => ctx.setProblem(null));
    expect(bar).not.toHaveTextContent('Auto-save delayed');
  });

  it('shows the origin when the record is not open, or tasks span records', () => {
    const {bar, store, register} = renderBar();
    const origin = () =>
      within(bar).queryByTestId('background-task-bar-origin');
    expect(origin()).toBeVisible();
    expect(origin()).toHaveTextContent('Site · S-1');

    act(() => {
      store.registerFormSession({recordId: 'rec-1'} as FormSessionHandle);
    });
    expect(origin()).toBeNull();

    act(() => {
      register({recordId: 'rec-2', recordLabel: 'S-2'});
    });
    expect(origin()).toBeVisible();

    act(() => {
      store.setRecordLabel('rec-1', 'Trench-2026-North-00012');
      store.setRecordLabel('rec-2', 'Trench-2026-North-00013');
    });
    // The end of a long name is kept whole, as that is what sets it apart
    expect(within(origin()!).getByText(/^.{3}0001[23]$/)).toBeInTheDocument();
    expect(origin()).toHaveAttribute(
      'title',
      expect.stringMatching(/^Site · Trench-2026-North-0001[23]$/)
    );
  });

  it('stops and saves every task at once, and retries any that failed', async () => {
    const store = new BackgroundTaskStore();
    const saved: string[] = [];
    /** Runs until stopped, then saves, failing the first `failures` times. */
    const record = (label: string, failures = 0) => {
      let stopped = false;
      return store.registerTask({
        recordId: `rec-${label}`,
        formId: 'site',
        fieldId: 'field',
        label,
        scope: 'notebook',
        controls: [{id: 'stop', label: 'Stop & Save'}],
        initialMeta: {},
        run: async ctx => {
          if (!stopped) {
            await new Promise<void>(resolve => {
              ctx.onAction(id => {
                if (id === 'stop') resolve();
              });
            });
            stopped = true;
            ctx.setHasUnsavedData(true);
          }
          if (failures-- > 0) throw new Error('disk full');
          saved.push(label);
        },
      });
    };
    const stopAll = () => screen.queryByRole('button', {name: /save all/});
    const failing = record('failing', 1);
    await store.stopTask(failing);
    const broken = record('broken', 5);
    render(
      <BackgroundTaskProvider projectId="p" store={store}>
        <BackgroundTaskBar />
      </BackgroundTaskProvider>
    );
    fireEvent.click(screen.getByLabelText('Open background tasks drawer'));
    expect(stopAll()).toBeVisible();

    // Nothing to stop: a failed task has its own Retry
    act(() => {
      void store.cancelTask(broken);
    });
    await waitFor(() => expect(stopAll()).toBeNull());

    const audio = record('audio');
    const track = record('track');
    const bad = record('bad', 5);
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', {name: /save all/}));
    });

    // One failure does not hold up the others
    await waitFor(() =>
      expect(saved.sort()).toEqual(['audio', 'failing', 'track'])
    );
    for (const id of [audio, track, failing]) {
      expect(store.getTaskSnapshot(id)?.status).toBe('completed');
    }
    expect(store.getTaskSnapshot(bad)?.status).toBe('failed');
    expect(screen.getByTestId(`bg-task-item-${bad}`)).toHaveTextContent(
      'disk full'
    );
    expect(stopAll()).toBeNull();
    await act(() => store.disposeAll());
  });

  it('sticks below the app header and under full-screen overlays', () => {
    const appBar = document.createElement('div');
    appBar.id = 'app-bar';
    Object.defineProperty(appBar, 'offsetHeight', {value: 76});
    document.body.append(appBar);
    const store = new BackgroundTaskStore();
    store.registerTask({
      recordId: 'rec-1',
      formId: 'Survey',
      fieldId: 'gps',
      label: 'GPS Track',
      scope: 'lineage',
      initialMeta: {},
      run: () => new Promise<void>(() => undefined),
    });

    render(
      <BackgroundTaskProvider projectId="p" store={store}>
        <BackgroundTaskBar />
      </BackgroundTaskProvider>
    );

    const style = getComputedStyle(screen.getByTestId('background-task-bar'));
    expect(style.top).toBe('76px');
    // pwa-camera-modal, the web camera, is at 1000
    expect(Number(style.zIndex)).toBeLessThan(1000);
    appBar.remove();
    store.disposeAll();
  });
});

describe('ScopeBoundaryDialog', () => {
  /** Asks about one task, which fails to save the first `failures` times. */
  function renderDialog({failures = 0, canKeepRunning = true} = {}) {
    const store = new BackgroundTaskStore();
    const id = store.registerTask({
      recordId: 'rec-1',
      formId: 'Survey',
      fieldId: 'gps',
      label: 'Transect GPS',
      recordLabel: 'Site 1',
      scope: 'lineage',
      initialMeta: {},
      run: async ctx => {
        await new Promise<void>(resolve => {
          ctx.onAction(() => resolve());
        });
        ctx.setHasUnsavedData(true);
        if (failures-- > 0) throw new Error('disk full');
      },
    });
    const calls = {
      onStay: vi.fn(),
      onProceed: vi.fn(),
      onSaveFailed: vi.fn(),
    };
    const show = () => (
      <BackgroundTaskProvider projectId="p" store={store}>
        <ScopeBoundaryDialog
          tasks={[store.getTaskSnapshot(id)!]}
          canKeepRunning={canKeepRunning}
          {...calls}
        />
      </BackgroundTaskProvider>
    );
    const {rerender} = render(show());
    const press = (name: string) =>
      act(async () => {
        fireEvent.click(screen.getByRole('button', {name}));
      });
    return {
      store,
      ...calls,
      press,
      status: () => store.getTaskSnapshot(id)?.status,
      scope: () => store.getTaskSnapshot(id)?.scope,
      refresh: () => rerender(show()),
    };
  }

  it('stays, or keeps the task running, without stopping it', async () => {
    const dialog = renderDialog();
    expect(screen.getByText('Transect GPS')).toBeInTheDocument();
    await dialog.press('Stay on form');
    expect(dialog.onStay).toHaveBeenCalledTimes(1);

    await dialog.press('Keep running');
    expect(dialog.onProceed).toHaveBeenCalledTimes(1);
    expect(dialog.scope()).toBe('notebook');
    expect(dialog.status()).toBe('running');
  });

  it('saves before going on, and does not go on if that fails', async () => {
    const dialog = renderDialog({failures: 1, canKeepRunning: false});
    expect(screen.queryByRole('button', {name: 'Keep running'})).toBeNull();
    await dialog.press('Stop & save, then continue');
    expect(dialog.onSaveFailed).toHaveBeenCalledTimes(1);
    expect(dialog.onProceed).not.toHaveBeenCalled();

    dialog.refresh();
    await dialog.press('Discard unsaved, then continue');
    expect(dialog.onProceed).toHaveBeenCalledTimes(1);
    expect(dialog.status()).toBe('failed');
  });
});

describe('TaskAlertHost', () => {
  it('shows one alert at a time, which only a button can close', async () => {
    const store = new BackgroundTaskStore();
    store.registerTask({
      recordId: 'rec-1',
      formId: 'Survey',
      formLabel: 'Site',
      fieldId: 'track',
      label: 'Track',
      scope: 'notebook',
      initialMeta: {},
      run: async ctx => {
        ctx.alert({severity: 'info', title: 'First'});
        ctx.alert({severity: 'info', title: 'Second'});
        await new Promise(() => {});
      },
    });
    render(
      <BackgroundTaskProvider projectId="p" store={store}>
        <TaskAlertHost />
      </BackgroundTaskProvider>
    );
    const dialog = screen.getByRole('alertdialog', {name: 'First'});
    expect(dialog).toHaveTextContent('Site');
    expect(screen.queryByText('Second')).toBeNull();

    fireEvent.keyDown(dialog, {key: 'Escape'});
    expect(store.getAlerts()).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', {name: 'OK'}));
    expect(
      await screen.findByRole('alertdialog', {name: 'Second'})
    ).toBeVisible();
  });
});

describe('BackgroundTaskProvider', () => {
  it('warns before the page closes while a task is active', () => {
    const store = new BackgroundTaskStore();
    render(
      <BackgroundTaskProvider projectId="p" store={store}>
        {null}
      </BackgroundTaskProvider>
    );
    const isWarned = () => {
      const event = new Event('beforeunload', {cancelable: true});
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(isWarned()).toBe(false);
    store.registerTask({
      recordId: 'rec-1',
      formId: 'Survey',
      fieldId: 'track',
      label: 'Track',
      scope: 'notebook',
      initialMeta: {},
      run: () => new Promise(() => {}),
    });
    expect(isWarned()).toBe(true);
  });
});
