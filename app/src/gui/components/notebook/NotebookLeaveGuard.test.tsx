// SPDX-License-Identifier: Apache-2.0
import {BackgroundTaskProvider, BackgroundTaskStore} from '@faims3/forms';
import {act, fireEvent, render, screen, waitFor} from '@testing-library/react';
import React from 'react';
import {createMemoryRouter, Outlet, RouterProvider} from 'react-router-dom';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {getNotebookRoute, NOTEBOOK_ROUTE_PATH} from '../../../constants/routes';
import {NotebookLeaveGuard} from './NotebookLeaveGuard';

const notebook = {serverId: 'server', projectId: 'project'};

vi.mock('../../../context/notebookRoute', () => ({
  useNotebookRoute: () => ({
    notebook: {serverId: 'server', projectId: 'project'},
  }),
}));

const {projects} = vi.hoisted(() => ({
  projects: {current: {projectId: 'project'} as object | undefined},
}));
vi.mock('../../../context/store', () => ({
  useAppSelector: (selector: (state: unknown) => unknown) => selector({}),
}));
vi.mock('../../../context/slices/projectSlice', () => ({
  selectProjectById: () => projects.current,
}));
beforeEach(() => {
  projects.current = {projectId: 'project'};
});

function setup(save: () => Promise<void> = async () => undefined) {
  const store = new BackgroundTaskStore({
    projectId: 'project',
    mode: 'preview',
  });
  const taskId = store.registerTask({
    recordId: 'rec-1',
    formId: 'Form',
    fieldId: 'audio',
    label: 'Interview',
    kind: 'continuous',
    scope: 'notebook',
    onLeaveScope: 'confirm',
    allowPromoteToNotebook: true,
    initialMeta: {},
    run: ctx =>
      new Promise<void>((resolve, reject) => {
        ctx.onAction(action => {
          if (action !== 'stop') return;
          ctx.setHasUnsavedData(true);
          save().then(resolve, reject);
        });
      }),
  });
  const router = createMemoryRouter(
    [
      {path: '/', element: <div>home</div>},
      {
        path: NOTEBOOK_ROUTE_PATH,
        element: (
          <BackgroundTaskProvider
            projectId="project"
            mode="preview"
            store={store}
          >
            <NotebookLeaveGuard />
            <Outlet />
          </BackgroundTaskProvider>
        ),
        children: [
          {index: true, element: <div>list</div>},
          {path: 'view-record/:recordId', element: <div>view</div>},
        ],
      },
    ],
    {initialEntries: [getNotebookRoute(notebook)]}
  );
  render(<RouterProvider router={router} />);
  return {store, taskId, router};
}

describe('NotebookLeaveGuard', () => {
  it('saves the task before leaving, without offering to keep it running', async () => {
    const save = vi.fn(async () => undefined);
    const {store, taskId, router} = setup(save);

    await act(() => router.navigate('/'));
    expect(router.state.location.pathname).toBe(getNotebookRoute(notebook));
    expect(screen.queryByRole('button', {name: 'Keep running'})).toBeNull();

    fireEvent.click(screen.getByRole('button', {name: /Stop & save/}));
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(save).toHaveBeenCalledTimes(1);
    expect(store.getTaskSnapshot(taskId)?.status).toBe('completed');
  });

  it('stays in the notebook when the save fails', async () => {
    const {store, taskId, router} = setup(async () => {
      throw new Error('disk full');
    });

    await act(() => router.navigate('/'));
    fireEvent.click(screen.getByRole('button', {name: /Stop & save/}));

    await screen.findByText(/could not be saved/);
    expect(router.state.location.pathname).toBe(getNotebookRoute(notebook));
    expect(store.getTaskSnapshot(taskId)?.status).toBe('failed');

    // The next attempt asks again, and lets the user give up on the data
    await act(() => router.navigate('/'));
    expect(router.state.location.pathname).toBe(getNotebookRoute(notebook));
    fireEvent.click(
      screen.getByRole('button', {name: 'Discard unsaved, then continue'})
    );
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  });

  it('leaves without asking when the notebook has been removed', async () => {
    projects.current = undefined;
    const {router} = setup();
    await act(() => router.navigate('/'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  });

  it('does not interrupt moves within the notebook', async () => {
    const {router} = setup();
    const target = `${getNotebookRoute(notebook)}/view-record/rec-1`;
    await act(() => router.navigate(target));
    expect(router.state.location.pathname).toBe(target);
  });
});
