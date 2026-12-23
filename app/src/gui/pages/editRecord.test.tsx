// SPDX-License-Identifier: Apache-2.0
import {
  BackgroundTaskProvider,
  BackgroundTaskStore,
  type EditableFormManagerHandle,
} from '@faims3/forms';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {useEffect} from 'react';
import {createMemoryRouter, RouterProvider} from 'react-router-dom';
import {describe, expect, it, vi} from 'vitest';
import {
  EDIT_RECORD_ROUTE_PATH,
  getEditRecordRoute,
  getNotebookRoute,
  NOTEBOOK_ROUTE_PATH,
} from '../../constants/routes';
import {EditRecordPage} from './editRecord';

const {notebook, project, user, uiSpec, revision, form} = vi.hoisted(() => ({
  /** Stands in for the open form's unsaved edits */
  form: {isPending: false, refreshHandle: () => {}},
  revision: {deleted: false, parents: [] as string[]},
  notebook: {serverId: 'server', projectId: 'project'},
  project: {projectId: 'project', uiSpecificationId: 'spec'},
  user: {username: 'tester', parsedToken: {}},
  uiSpec: {viewsets: {Form: {label: 'Form'}}},
}));

vi.mock('@faims3/forms', async importOriginal => ({
  ...(await importOriginal<typeof import('@faims3/forms')>()),
  EditableFormManager: ({
    initialEdited,
    mode,
    onReady,
  }: {
    initialEdited?: boolean;
    mode: string;
    onReady: (handle: EditableFormManagerHandle) => void;
  }) => {
    useEffect(() => {
      form.refreshHandle = () =>
        onReady({
          flushSave: async () => {},
          hasPendingChanges: () => form.isPending,
          isAttachmentSaving: () => false,
        });
      form.refreshHandle();
    }, [onReady]);
    return (
      <div data-edited={Boolean(initialEdited)} data-mode={mode}>
        the form
      </div>
    );
  },
}));
vi.mock('@faims3/data-model', async importOriginal => ({
  ...(await importOriginal<typeof import('@faims3/data-model')>()),
  DataEngine: class {
    form = {
      getExistingFormData: async () => ({
        formId: 'Form',
        data: {},
        revisionId: 'rev-1',
        context: {hrid: 'Site 1', record: {}, revision},
      }),
    };
  },
}));
vi.mock('../../context/notebookRoute', () => ({
  useNotebookRoute: () => ({notebook, notebookRoute: '/notebook'}),
}));
vi.mock('../../context/store', () => ({
  useAppSelector: (selector: (state: unknown) => unknown) => selector({}),
}));
vi.mock('../../context/slices/authSlice', () => ({
  selectActiveUser: () => user,
}));
vi.mock('../../context/slices/projectSlice', () => ({
  isActivatedProject: () => true,
  projectUiDefinition: () => undefined,
  selectProjectById: () => project,
}));
vi.mock('../../context/slices/helpers/compiledSpecService', () => ({
  compiledSpecService: {getSpec: () => uiSpec},
}));
vi.mock('../../context/slices/helpers/notebookDefinition', () => ({
  isNotebookDesignLocked: () => false,
}));
vi.mock('../../utils/attachmentService', () => ({
  createProjectAttachmentService: () => ({}),
}));
vi.mock('../../utils/customHooks', () => ({
  useIsOnline: () => ({isOnline: true}),
  useUiSpecLayout: () => ({data: undefined}),
}));
vi.mock('../../utils/database', () => ({tryLocalGetDataDb: () => ({})}));
vi.mock('../../utils/remoteProjectRemoval', () => ({NOTEBOOK_LIST_ROUTE: '/'}));
vi.mock('../../utils/useIncrementerService', () => ({
  useAutoIncrementService: () => ({}),
}));
vi.mock('../components/autoincrement/edit-form', () => ({
  AutoIncrementEditForm: () => null,
}));
vi.mock('../components/notebook/NotebookSchemaCompatibility', () => ({
  NotebookDesignLockedAlert: () => null,
}));

const recordList = getNotebookRoute(notebook);
const recordPath = (recordId: string) =>
  getEditRecordRoute({...notebook, recordId});

/** Opens rec-1 for editing, with a recording in progress. */
async function setup(save: () => Promise<void> = async () => undefined) {
  const store = new BackgroundTaskStore();
  const taskId = store.registerTask({
    recordId: 'rec-1',
    formId: 'Form',
    fieldId: 'audio',
    label: 'Interview',
    scope: 'lineage',
    initialMeta: {},
    run: ctx =>
      new Promise<void>((resolve, reject) => {
        ctx.onAction(action => {
          if (action === 'stop') save().then(resolve, reject);
        });
      }),
  });
  const router = createMemoryRouter(
    [
      {path: '/', element: <div>home</div>},
      {
        path: NOTEBOOK_ROUTE_PATH,
        children: [
          {index: true, element: <div>list</div>},
          {path: EDIT_RECORD_ROUTE_PATH, element: <EditRecordPage />},
        ],
      },
    ],
    {initialEntries: [recordPath('rec-1')]}
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <BackgroundTaskProvider projectId="project" store={store}>
        <RouterProvider router={router} />
      </BackgroundTaskProvider>
    </QueryClientProvider>
  );
  await screen.findByText('the form');
  const path = () => router.state.location.pathname;
  return {store, taskId, router, path};
}

describe('leaving a record with a recording in progress', () => {
  it('stays on the record, still recording, if the user chooses to', async () => {
    const {store, taskId, router, path} = await setup();
    await act(() => router.navigate(recordList));
    expect(path()).toBe(recordPath('rec-1'));

    fireEvent.click(screen.getByRole('button', {name: /Stay/}));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(path()).toBe(recordPath('rec-1'));
    expect(store.getTaskSnapshot(taskId)?.status).toBe('running');
  });

  it('saves the recording before leaving', async () => {
    const save = vi.fn(async () => undefined);
    const {store, taskId, router, path} = await setup(save);
    await act(() => router.navigate(recordList));
    fireEvent.click(screen.getByRole('button', {name: /Stop & save/}));

    await waitFor(() => expect(path()).toBe(recordList));
    expect(save).toHaveBeenCalledTimes(1);
    expect(store.getTaskSnapshot(taskId)?.status).toBe('completed');
  });

  it('stays and explains when the recording cannot be saved', async () => {
    const {router, path} = await setup(async () => {
      throw new Error('disk full');
    });
    await act(() => router.navigate(recordList));
    fireEvent.click(screen.getByRole('button', {name: /Stop & save/}));

    await screen.findByText(/could not be saved/);
    expect(path()).toBe(recordPath('rec-1'));
  });

  it('can keep recording elsewhere in the notebook, but not outside it', async () => {
    const {store, taskId, router, path} = await setup();
    await act(() => router.navigate('/'));
    expect(screen.queryByRole('button', {name: 'Keep running'})).toBeNull();
    fireEvent.click(screen.getByRole('button', {name: /Stay/}));

    await act(() => router.navigate(recordList));
    fireEvent.click(await screen.findByRole('button', {name: 'Keep running'}));
    await waitFor(() => expect(path()).toBe(recordList));
    expect(store.getTaskSnapshot(taskId)).toMatchObject({
      status: 'running',
      scope: 'notebook',
    });
  });

  it('does not ask when opening a child of the record', async () => {
    const {router, path} = await setup();
    await act(() =>
      router.navigate(recordPath('child-1'), {
        state: {
          mode: 'child',
          lineage: [
            {
              recordId: 'rec-1',
              fieldId: 'children',
              parentMode: 'parent',
              relationType: 'parent',
              explorationType: 'visited',
            },
          ],
        },
      })
    );
    expect(path()).toBe(recordPath('child-1'));
  });
});

describe('leaving while the form is saving', () => {
  it('asks the user to wait, and does not leave by itself later', async () => {
    const {store, taskId, router, path} = await setup();
    await act(() => store.stopTask(taskId));
    form.isPending = true;
    try {
      await act(() => router.navigate(recordList));
      expect(screen.queryByText(/Please wait/)).not.toBeNull();
    } finally {
      form.isPending = false;
    }
    // The form hands over a new handle once it has saved
    await act(async () => form.refreshHandle());
    expect(path()).toBe(recordPath('rec-1'));

    await act(() => router.navigate(recordList));
    expect(path()).toBe(recordList);
  });
});

describe('opening a record that has no form to show', () => {
  it('lets background saves to it carry on', async () => {
    revision.deleted = true;
    try {
      const store = new BackgroundTaskStore();
      let save!: () => Promise<void>;
      store.registerTask({
        recordId: 'rec-1',
        formId: 'Form',
        fieldId: 'track',
        label: 'Track',
        scope: 'notebook',
        initialMeta: {},
        run: ctx => {
          save = () => ctx.field.updateData(() => 'points');
          return new Promise(() => {});
        },
      });
      const router = createMemoryRouter(
        [
          {
            path: NOTEBOOK_ROUTE_PATH,
            children: [
              {path: EDIT_RECORD_ROUTE_PATH, element: <EditRecordPage />},
            ],
          },
        ],
        {initialEntries: [recordPath('rec-1')]}
      );
      render(
        <QueryClientProvider client={new QueryClient()}>
          <BackgroundTaskProvider projectId="project" store={store}>
            <RouterProvider router={router} />
          </BackgroundTaskProvider>
        </QueryClientProvider>
      );
      await screen.findByText(/has been deleted/);
      // It gets as far as finding that this store has nowhere to save to
      await expect(save()).rejects.toThrow('not open');
    } finally {
      revision.deleted = false;
    }
  });
});

describe('reopening a record whose recording kept running', () => {
  it.each([
    // The first revision has no parent, so 'parent' mode must add its own
    {leaseMode: 'new', isEdited: 'false'},
    {leaseMode: 'parent', isEdited: 'true'},
  ] as const)(
    'reuses a $leaseMode revision in parent mode: $isEdited',
    async ({leaseMode, isEdited}) => {
      const store = new BackgroundTaskStore();
      vi.spyOn(store, 'prepareForAttach').mockResolvedValue({
        revisionId: 'rev-1',
        mode: leaseMode,
        hasCreatedWorkingRevision: true,
        activeUser: 'tester',
      });
      const router = createMemoryRouter(
        [
          {
            path: NOTEBOOK_ROUTE_PATH,
            children: [
              {path: EDIT_RECORD_ROUTE_PATH, element: <EditRecordPage />},
            ],
          },
        ],
        {
          initialEntries: [
            getEditRecordRoute({
              ...notebook,
              recordId: 'rec-1',
              mode: 'parent',
            }),
          ],
        }
      );
      render(
        <QueryClientProvider client={new QueryClient()}>
          <BackgroundTaskProvider projectId="project" store={store}>
            <RouterProvider router={router} />
          </BackgroundTaskProvider>
        </QueryClientProvider>
      );
      const form = await screen.findByText('the form');
      expect(form.dataset.edited).toBe(isEdited);
    }
  );
});

describe('opening a record with a link from when it was being created', () => {
  it.each([
    {parents: [], mode: 'new'},
    {parents: ['rev-0'], mode: 'parent'},
  ])('uses $mode mode when its parents are $parents', async expected => {
    revision.parents = expected.parents;
    try {
      const router = createMemoryRouter(
        [
          {
            path: NOTEBOOK_ROUTE_PATH,
            children: [
              {path: EDIT_RECORD_ROUTE_PATH, element: <EditRecordPage />},
            ],
          },
        ],
        {
          initialEntries: [
            getEditRecordRoute({...notebook, recordId: 'rec-1', mode: 'new'}),
          ],
        }
      );
      render(
        <QueryClientProvider client={new QueryClient()}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      );
      const form = await screen.findByText('the form');
      expect(form.dataset.mode).toBe(expected.mode);
    } finally {
      revision.parents = [];
    }
  });
});
