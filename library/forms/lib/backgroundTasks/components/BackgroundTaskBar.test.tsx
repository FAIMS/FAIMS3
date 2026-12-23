// SPDX-License-Identifier: Apache-2.0
import '@testing-library/jest-dom/vitest';
import {
  act,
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

describe('BackgroundTaskBar & BackgroundTaskDrawer', () => {
  it('renders active continuous task telemetry, quick actions, and drawer Go to field navigation', async () => {
    const onNavigate = vi.fn();
    const actionSpy = vi.fn();
    const store = new BackgroundTaskStore({
      projectId: 'proj-1',
      mode: 'preview',
      onNavigateToField: onNavigate,
    });

    store.registerTask({
      recordId: 'rec-parent',
      formId: 'Survey',
      fieldId: 'interview_audio',
      label: 'Interview Audio',
      recordLabel: 'Site 42',
      fieldLabel: 'Interview Audio',
      kind: 'continuous',
      scope: 'lineage',
      onLeaveScope: 'confirm',
      trayVisibility: 'always',
      controls: [
        {id: 'pause', label: 'Pause', icon: 'pause'},
        {id: 'stop', label: 'Stop & Save', icon: 'stop', color: 'error'},
      ],
      initialMeta: {},
      run: async ctx => {
        ctx.reportProgress({mode: 'indeterminate', label: 'Recording · 0:15'});
        await new Promise<void>(resolve => {
          ctx.onAction(actionId => {
            actionSpy(actionId);
            if (actionId === 'stop') resolve();
          });
        });
      },
    });

    render(
      <BackgroundTaskProvider projectId="proj-1" mode="preview" store={store}>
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
    const store = new BackgroundTaskStore({
      projectId: 'proj-1',
      mode: 'preview',
    });
    const never = () => new Promise<void>(() => undefined);

    store.registerTask({
      recordId: 'rec-1',
      formId: 'Survey',
      fieldId: 'audio',
      label: 'Audio',
      kind: 'continuous',
      scope: 'lineage',
      onLeaveScope: 'confirm',
      trayVisibility: 'always',
      initialMeta: {},
      run: never,
    });
    store.registerTask({
      recordId: 'rec-1',
      formId: 'Survey',
      fieldId: 'gps',
      label: 'GPS Track',
      kind: 'continuous',
      scope: 'lineage',
      onLeaveScope: 'confirm',
      trayVisibility: 'always',
      initialMeta: {},
      run: never,
    });

    render(
      <BackgroundTaskProvider projectId="proj-1" mode="preview" store={store}>
        <BackgroundTaskBar />
      </BackgroundTaskProvider>
    );

    expect(screen.getByText('+1 more')).toBeInTheDocument();
    store.disposeAll();
  });

  it('names the form each task belongs to, and hides raw record IDs', async () => {
    const store = new BackgroundTaskStore({projectId: 'p', mode: 'preview'});
    const register = (recordId: string, form: string, recordLabel: string) =>
      store.registerTask({
        recordId,
        formId: `${form}-id`,
        fieldId: 'gps',
        label: `${form} track`,
        formLabel: form,
        recordLabel,
        kind: 'continuous',
        scope: 'lineage',
        onLeaveScope: 'confirm',
        trayVisibility: 'always',
        initialMeta: {},
        run: () => new Promise<void>(() => undefined),
      });
    const siteTask = register('rec-1', 'Site', '1234');
    // No HRID, so the label is the record's own ID
    const surveyTask = register('rec-2', 'Survey', 'rec-2');

    render(
      <BackgroundTaskProvider projectId="p" mode="preview" store={store}>
        <BackgroundTaskBar />
      </BackgroundTaskProvider>
    );
    fireEvent.click(screen.getByLabelText('Open background tasks drawer'));
    await screen.findByText('Background Tasks (2)');

    const site = within(screen.getByTestId(`bg-task-item-${siteTask}`));
    expect(site.getByText('Site')).toBeInTheDocument();
    expect(site.getByText(/1234/)).toBeInTheDocument();
    const survey = within(screen.getByTestId(`bg-task-item-${surveyTask}`));
    expect(survey.getByText('Survey')).toBeInTheDocument();
    expect(survey.queryByText(/rec-2/)).toBeNull();
    store.disposeAll();
  });

  it('sticks below the app header and under full-screen overlays', () => {
    const appBar = document.createElement('div');
    appBar.id = 'app-bar';
    Object.defineProperty(appBar, 'offsetHeight', {value: 76});
    document.body.append(appBar);
    const store = new BackgroundTaskStore({projectId: 'p', mode: 'preview'});
    store.registerTask({
      recordId: 'rec-1',
      formId: 'Survey',
      fieldId: 'gps',
      label: 'GPS Track',
      kind: 'continuous',
      scope: 'lineage',
      onLeaveScope: 'confirm',
      trayVisibility: 'always',
      initialMeta: {},
      run: () => new Promise<void>(() => undefined),
    });

    render(
      <BackgroundTaskProvider projectId="p" mode="preview" store={store}>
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
  it('exposes Stay, Keep running, and Stop & save actions', () => {
    const onStay = vi.fn();
    const onKeepRunning = vi.fn();
    const onStopAndContinue = vi.fn();

    render(
      <ScopeBoundaryDialog
        open
        tasks={[
          {
            id: 'task-1',
            recordId: 'rec-1',
            formId: 'Survey',
            fieldId: 'gps',
            label: 'Transect GPS',
            recordLabel: 'Site 1',
            kind: 'continuous',
            scope: 'lineage',
            onLeaveScope: 'confirm',
            allowPromoteToNotebook: true,
            trayVisibility: 'always',
            status: 'running',
            progress: {mode: 'indeterminate', label: '12 pts · 120 m'},
            meta: {},
            controls: [],
            createdAt: Date.now(),
            hasUnsavedData: false,
            isRecordAttached: true,
            isFieldMounted: true,
            updatedAt: Date.now(),
          },
        ]}
        onStay={onStay}
        onKeepRunning={onKeepRunning}
        onStopAndContinue={onStopAndContinue}
      />
    );

    expect(screen.getByText('Transect GPS')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', {name: 'Stay on form'}));
    expect(onStay).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', {name: 'Keep running'}));
    expect(onKeepRunning).toHaveBeenCalledTimes(1);

    fireEvent.click(
      screen.getByRole('button', {name: 'Stop & save, then continue'})
    );
    expect(onStopAndContinue).toHaveBeenCalledTimes(1);
  });
});

describe('TaskAlertHost', () => {
  it('shows one alert at a time, and lets an alert draw itself', async () => {
    const store = new BackgroundTaskStore({projectId: 'p', mode: 'preview'});
    const responses: unknown[] = [];
    store.registerTask({
      recordId: 'rec-1',
      formId: 'Survey',
      formLabel: 'Site',
      fieldId: 'track',
      label: 'Track',
      kind: 'continuous',
      scope: 'notebook',
      onLeaveScope: 'confirm',
      initialMeta: {},
      run: async ctx => {
        void ctx
          .alert({severity: 'info', title: 'Standard', dismissible: true})
          .then(r => responses.push(r));
        void ctx
          .alert({
            severity: 'info',
            title: 'Custom',
            display: {
              render: ({alert, onAction}) => (
                <button onClick={() => onAction('ok')}>{alert.title}!</button>
              ),
            },
          })
          .then(r => responses.push(r));
        await new Promise(() => {});
      },
    });
    render(
      <BackgroundTaskProvider projectId="p" mode="preview" store={store}>
        <TaskAlertHost />
      </BackgroundTaskProvider>
    );
    const dialog = screen.getByRole('alertdialog', {name: 'Standard'});
    expect(dialog).toHaveTextContent('Site');
    expect(screen.queryByText('Custom!')).toBeNull();

    fireEvent.keyDown(dialog, {key: 'Escape'});
    fireEvent.click(await screen.findByText('Custom!'));
    await waitFor(() =>
      expect(responses).toEqual([
        {type: 'dismissed'},
        {type: 'action', actionId: 'ok'},
      ])
    );
  });
});
