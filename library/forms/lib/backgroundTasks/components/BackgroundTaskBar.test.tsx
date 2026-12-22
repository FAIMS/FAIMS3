// SPDX-License-Identifier: Apache-2.0
import '@testing-library/jest-dom/vitest';
import {act, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {BackgroundTaskProvider} from '../context';
import {BackgroundTaskBar} from './BackgroundTaskBar';
import {ScopeBoundaryDialog} from './ScopeBoundaryDialog';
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
    expect(screen.getByText('Active across child forms')).toBeInTheDocument();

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
            showAfterMs: 0,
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
