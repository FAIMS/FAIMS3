// SPDX-License-Identifier: Apache-2.0
/**
 * Ending or replacing the user's session from the app bar, with work open in a
 * notebook. Uses the real menu, guards and auth slice, around a stand-in form.
 */
import '@testing-library/jest-dom/vitest';
import {
  BackgroundTaskProvider,
  BackgroundTaskStore,
  EditableFormManagerHandle,
} from '@faims3/forms';
import {Role, TokenContents} from '@faims3/data-model';
import {configureStore} from '@reduxjs/toolkit';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {useEffect} from 'react';
import {Provider} from 'react-redux';
import {createMemoryRouter, Outlet, RouterProvider} from 'react-router-dom';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {TolerantPrivateRoute} from '../../../constants/privateRouter';
import {
  EDIT_RECORD_ROUTE_PATH,
  getEditRecordRoute,
  getNotebookRoute,
  NOTEBOOK_ROUTE_PATH,
  SIGN_IN,
} from '../../../constants/routes';
import authReducer, {
  assignServerConnection,
  logout,
  setActiveUser,
} from '../../../context/slices/authSlice';
import {EditRecordPage} from '../../pages/editRecord';
import {NotebookLeaveGuard} from '../notebook/NotebookLeaveGuard';
import AppBarAuth from './appbarAuth';
import ImpersonationBanner from './impersonation-banner';

const {notebook, form, impersonateUser} = vi.hoisted(() => ({
  notebook: {serverId: 'server', projectId: 'project'},
  // The open form's state, and how saving it goes
  form: {
    pending: false,
    attachments: false,
    save: async () => undefined as void,
  },
  impersonateUser: vi.fn(),
}));

vi.mock('@faims3/forms', async importOriginal => ({
  ...(await importOriginal<typeof import('@faims3/forms')>()),
  EditableFormManager: ({
    onReady,
  }: {
    onReady: (handle: EditableFormManagerHandle) => void;
  }) => {
    useEffect(() => {
      onReady({
        hasPendingChanges: () => form.pending,
        isAttachmentSaving: () => form.attachments,
        flushSave: async () => {
          await form.save();
          form.pending = false;
        },
      });
    }, [onReady]);
    return <div>the form</div>;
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
        context: {
          hrid: 'Site 1',
          record: {},
          revision: {deleted: false, parents: []},
        },
      }),
    };
  },
}));
vi.mock('../../../context/notebookRoute', () => ({
  useNotebookRoute: () => ({notebook, notebookRoute: '/notebook'}),
}));
vi.mock('../../../context/store', async () => {
  const {useDispatch, useSelector} = await import('react-redux');
  return {useAppDispatch: useDispatch, useAppSelector: useSelector};
});
vi.mock('../../../context/slices/projectSlice', () => ({
  isActivatedProject: () => true,
  projectUiDefinition: () => undefined,
  selectProjectById: () => project,
  updateDatabaseCredentials: () => ({type: 'updateDatabaseCredentials'}),
  initialiseProjects: () => ({type: 'initialiseProjects'}),
}));
const project = {projectId: 'project', uiSpecificationId: 'spec'};
vi.mock('../../../context/slices/helpers/compiledSpecService', () => ({
  compiledSpecService: {getSpec: () => ({viewsets: {Form: {label: 'Form'}}})},
}));
vi.mock('../../../context/slices/helpers/notebookDefinition', () => ({
  isNotebookDesignLocked: () => false,
}));
vi.mock('../../../utils/apiOperations/users', () => ({
  impersonateUser,
  listAllUsers: async () => [{_id: 'worker', name: 'Worker', emails: []}],
}));
vi.mock('../../../utils/apiOperations/auth', () => ({
  requestTokenRefresh: vi.fn(),
}));
vi.mock('../../../users', () => ({
  parseToken: (token: string) => parsedToken(token),
}));
vi.mock('../../../utils/attachmentService', () => ({
  createProjectAttachmentService: () => ({}),
}));
vi.mock('../../../utils/customHooks', () => ({
  useIsOnline: () => ({isOnline: true}),
  useUiSpecLayout: () => ({data: undefined}),
}));
vi.mock('../../../utils/database', () => ({tryLocalGetDataDb: () => ({})}));
vi.mock('../../../utils/remoteProjectRemoval', () => ({
  NOTEBOOK_LIST_ROUTE: '/',
}));
vi.mock('../../../utils/useIncrementerService', () => ({
  useAutoIncrementService: () => ({}),
}));
vi.mock('../autoincrement/edit-form', () => ({
  AutoIncrementEditForm: () => null,
}));
vi.mock('../notebook/NotebookSchemaCompatibility', () => ({
  NotebookDesignLockedAlert: () => null,
}));
vi.mock('../feedback/FeedbackDialog', () => ({default: () => null}));

const parsedToken = (username: string) =>
  ({
    username,
    name: username,
    server: 'server',
    exp: Date.now() / 1000 + 3600,
    globalRoles: [Role.GENERAL_ADMIN],
    resourceRoles: [],
  }) as unknown as TokenContents;

const recordPath = getEditRecordRoute({...notebook, recordId: 'rec-1'});
const listPath = getNotebookRoute(notebook);

const fetchMock = vi.fn();
beforeEach(() => {
  form.pending = false;
  form.attachments = false;
  form.save = async () => undefined;
  fetchMock.mockReset().mockResolvedValue({ok: true});
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    }
  );
  impersonateUser
    .mockReset()
    .mockResolvedValue({accessToken: 'worker', refreshToken: 'r'});
});
afterEach(() => vi.unstubAllGlobals());

function makeStore(users: string[], impersonatingUser?: string) {
  const redux = configureStore({
    reducer: {
      auth: authReducer,
      projects: () => ({
        servers: {server: {serverId: 'server', serverUrl: 'http://server'}},
      }),
    },
  });
  users.forEach((username, i) =>
    redux.dispatch(
      assignServerConnection({
        serverId: 'server',
        username,
        token: username,
        refreshToken: 'r',
        parsedToken: parsedToken(username),
        impersonatingUser: i === 0 ? impersonatingUser : undefined,
      })
    )
  );
  redux.dispatch(setActiveUser({serverId: 'server', username: users[0]}));
  return redux;
}

/** Opens a page as the first of the given users. */
async function setup({
  path = recordPath,
  users = ['ada'],
  impersonatingUser,
  saveTask,
}: {
  path?: string;
  users?: string[];
  impersonatingUser?: string;
  /** Adds a recording in progress, which saves with this when stopped */
  saveTask?: () => Promise<void>;
} = {}) {
  const redux = makeStore(users, impersonatingUser);
  const tasks = new BackgroundTaskStore({
    projectId: 'project',
    mode: 'preview',
  });
  if (saveTask) {
    tasks.registerTask({
      recordId: 'rec-1',
      formId: 'Form',
      fieldId: 'audio',
      label: 'Interview',
      kind: 'continuous',
      scope: 'notebook',
      onLeaveScope: 'confirm',
      initialMeta: {},
      run: ctx =>
        new Promise<void>((resolve, reject) => {
          ctx.onAction(action => {
            if (action !== 'stop') return;
            ctx.setHasUnsavedData(true);
            saveTask().then(resolve, reject);
          });
        }),
    });
  }
  const router = createMemoryRouter(
    [
      {
        element: (
          <>
            <AppBarAuth />
            <ImpersonationBanner />
            <Outlet />
          </>
        ),
        children: [
          {
            path: '/',
            element: (
              <TolerantPrivateRoute>
                <div>home</div>
              </TolerantPrivateRoute>
            ),
          },
          {path: SIGN_IN, element: <div>sign in page</div>},
          {path: '/about-build', element: <div>about</div>},
          {
            path: NOTEBOOK_ROUTE_PATH,
            element: (
              <TolerantPrivateRoute>
                <BackgroundTaskProvider
                  projectId="project"
                  mode="preview"
                  store={tasks}
                >
                  <NotebookLeaveGuard />
                  <Outlet />
                </BackgroundTaskProvider>
              </TolerantPrivateRoute>
            ),
            children: [
              {index: true, element: <div>list</div>},
              {path: EDIT_RECORD_ROUTE_PATH, element: <EditRecordPage />},
            ],
          },
        ],
      },
    ],
    {initialEntries: [path]}
  );
  render(
    <Provider store={redux}>
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </Provider>
  );
  if (path === recordPath) await screen.findByText('the form');
  return {
    redux,
    router,
    tasks,
    at: () => router.state.location.pathname,
    user: () => redux.getState().auth.activeUser?.username,
  };
}

const button = (name: string | RegExp) => screen.getByRole('button', {name});
const openMenu = () => fireEvent.click(screen.getByTestId('app-nav-user-menu'));
const tapLogout = async () => {
  openMenu();
  await act(async () => {
    fireEvent.click(screen.getByTestId('app-nav-logout'));
  });
};
/** Long enough for anything left waiting to have happened. */
const settle = () => act(() => new Promise(resolve => setTimeout(resolve, 50)));

describe('logging out with a record open', () => {
  it('asks even when everything is saved, then logs out', async () => {
    const {at, user} = await setup();
    await tapLogout();
    expect(screen.getByText('This record is not finished')).toBeVisible();
    expect(screen.getByText(/is saved on this device/)).toBeVisible();
    expect(user()).toBe('ada');

    fireEvent.click(button('Log out'));
    await screen.findByText('sign in page');
    expect(at()).toBe(SIGN_IN);
    expect(user()).toBeUndefined();
  });

  it('stays, and does not log out on a later navigation', async () => {
    const {router, at, user} = await setup();
    await tapLogout();
    fireEvent.click(button('Stay'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(at()).toBe(recordPath);

    // Ordinary navigation is as before: nothing is pending, so nothing is asked
    await act(() => router.navigate('/'));
    await settle();
    expect(at()).toBe('/');
    expect(user()).toBe('ada');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('waits for photos and the form to save before logging out', async () => {
    form.pending = true;
    form.attachments = true;
    let finishSave = () => {};
    const save = vi.fn(() => new Promise<void>(r => (finishSave = r)));
    form.save = save;
    const {at, user} = await setup();
    await tapLogout();
    fireEvent.click(button('Log out'));
    await settle();
    expect(button('Saving…')).toBeDisabled();
    expect(save).not.toHaveBeenCalled();

    form.attachments = false;
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    await settle();
    expect(at()).toBe(recordPath);
    expect(user()).toBe('ada');

    finishSave();
    await screen.findByText('sign in page');
    expect(user()).toBeUndefined();
  });

  it('can stay while a save is under way, and is not logged out after', async () => {
    form.pending = true;
    let finishSave = () => {};
    form.save = () => new Promise<void>(r => (finishSave = r));
    const {at, user} = await setup();
    await tapLogout();
    fireEvent.click(button('Log out'));
    await settle();
    fireEvent.click(button('Stay'));
    finishSave();
    await settle();
    expect(at()).toBe(recordPath);
    expect(user()).toBe('ada');
  });

  it('stays logged in, still recording, when the form cannot be saved', async () => {
    form.pending = true;
    form.save = async () => {
      throw new Error('disk full');
    };
    const saveTask = vi.fn(async () => undefined);
    const {tasks, at, user} = await setup({saveTask});
    await tapLogout();
    fireEvent.click(button('Stop & save, then log out'));

    await screen.findByText(/you are still logged in/);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(at()).toBe(recordPath);
    expect(user()).toBe('ada');
    expect(saveTask).not.toHaveBeenCalled();
    expect(tasks.getSnapshots()[0].status).toBe('running');
  });

  it('covers a recording in the same prompt, and saves what it leaves in the form', async () => {
    const order: string[] = [];
    form.save = async () => {
      order.push('form');
    };
    const {user} = await setup({
      saveTask: async () => {
        order.push(`task as ${user()}`);
        form.pending = true;
      },
    });
    await tapLogout();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByText('Interview')).toBeVisible();

    fireEvent.click(button('Stop & save, then log out'));
    await screen.findByText('sign in page');
    expect(order).toEqual(['task as ada', 'form']);
  });

  it('stays when a recording cannot be saved, then offers to discard it', async () => {
    const {at, user} = await setup({
      saveTask: async () => {
        throw new Error('disk full');
      },
    });
    await tapLogout();
    fireEvent.click(button('Stop & save, then log out'));
    await screen.findByText(/you are still logged in/);
    expect(at()).toBe(recordPath);
    expect(user()).toBe('ada');

    await tapLogout();
    expect(button('Try saving again, then log out')).toBeEnabled();
    fireEvent.click(button('Discard unsaved, then log out'));
    await screen.findByText('sign in page');
    expect(user()).toBeUndefined();
  });
});

describe('logging out from the rest of the notebook', () => {
  it('does not ask when nothing is running', async () => {
    const {user} = await setup({path: listPath});
    await tapLogout();
    await screen.findByText('sign in page');
    expect(user()).toBeUndefined();
  });

  it('stays, with the recording still running', async () => {
    const {tasks, at, user} = await setup({
      path: listPath,
      saveTask: async () => undefined,
    });
    await tapLogout();
    fireEvent.click(button(/Stay/));
    await settle();
    expect(at()).toBe(listPath);
    expect(user()).toBe('ada');
    expect(tasks.getSnapshots()[0].status).toBe('running');
  });

  it('saves the recording as the current user, then logs out', async () => {
    let savedAs: string | undefined;
    const {user} = await setup({
      path: listPath,
      saveTask: async () => {
        savedAs = user();
      },
    });
    await tapLogout();
    fireEvent.click(button(/Stop & save/));
    await screen.findByText('sign in page');
    expect(savedAs).toBe('ada');
    expect(user()).toBeUndefined();
  });

  it('stays logged in when the recording cannot be saved', async () => {
    const {at, user} = await setup({
      path: listPath,
      saveTask: async () => {
        throw new Error('disk full');
      },
    });
    await tapLogout();
    fireEvent.click(button(/Stop & save/));
    await screen.findByText(/could not be saved/);
    await settle();
    expect(at()).toBe(listPath);
    expect(user()).toBe('ada');
  });
});

describe('logging out in general', () => {
  it('works offline', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const {user} = await setup({path: '/'});
    await tapLogout();
    await screen.findByText('sign in page');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(user()).toBeUndefined();
  });

  it('does not wait for a server that never answers', async () => {
    fetchMock.mockReturnValue(new Promise(() => {}));
    const {user} = await setup({path: '/'});
    await tapLogout();
    expect(user()).toBeUndefined();
  });

  it('stays on the page when outside a notebook', async () => {
    const {at, user} = await setup({path: '/about-build'});
    await tapLogout();
    await settle();
    expect(at()).toBe('/about-build');
    expect(user()).toBeUndefined();
  });

  it.each(['/about-build', listPath])(
    'logs out one user on a double tap, from %s',
    async path => {
      const {user} = await setup({path, users: ['ada', 'bob']});
      openMenu();
      const item = screen.getByTestId('app-nav-logout');
      fireEvent.click(item);
      fireEvent.click(item);
      await settle();
      fireEvent.click(item);
      await settle();
      expect(user()).toBe('bob');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  );

  it('leaves the active user alone when logging out another', async () => {
    const redux = makeStore(['ada', 'bob']);
    await redux.dispatch(logout({serverId: 'server', username: 'bob'}));
    expect(redux.getState().auth.activeUser?.username).toBe('ada');
  });
});

describe('changing user with a record open', () => {
  const switchToBob = async () => {
    openMenu();
    fireEvent.click(screen.getByText('Switch Account'));
    await act(async () => {
      fireEvent.click(screen.getByText('bob'));
    });
  };

  it('asks before switching account', async () => {
    const {at, user} = await setup({users: ['ada', 'bob']});
    await switchToBob();
    expect(user()).toBe('ada');
    fireEvent.click(button('Stay'));
    await settle();
    expect(user()).toBe('ada');
    expect(at()).toBe(recordPath);

    await switchToBob();
    fireEvent.click(button('Switch account'));
    await waitFor(() => expect(user()).toBe('bob'));
    expect(at()).toBe('/');
  });

  it('goes home when switching from outside a notebook', async () => {
    const {at, user} = await setup({
      path: '/about-build',
      users: ['ada', 'bob'],
    });
    await switchToBob();
    await waitFor(() => expect(user()).toBe('bob'));
    expect(at()).toBe('/');
  });

  it('asks before starting to impersonate', async () => {
    const {at, user} = await setup();
    openMenu();
    fireEvent.click(screen.getByTestId('app-nav-impersonate'));
    fireEvent.click(await screen.findByTestId('app-impersonate-user-row'));
    fireEvent.click(await screen.findByRole('button', {name: 'Stay'}));
    await settle();
    expect(impersonateUser).not.toHaveBeenCalled();
    expect(at()).toBe(recordPath);

    fireEvent.click(screen.getByTestId('app-impersonate-user-row'));
    fireEvent.click(
      await screen.findByRole('button', {name: 'Impersonate user'})
    );
    await waitFor(() => expect(user()).toBe('worker'));
    expect(impersonateUser).toHaveBeenCalledTimes(1);
    expect(at()).toBe('/');
  });

  it('asks before ending impersonation', async () => {
    const {redux, at, user} = await setup({
      users: ['worker', 'ada'],
      impersonatingUser: 'ada',
    });
    const tapReturn = () =>
      act(async () => {
        fireEvent.click(screen.getByTestId('app-impersonation-return-button'));
      });
    await tapReturn();
    fireEvent.click(button('Stay'));
    await settle();
    expect(user()).toBe('worker');
    expect(at()).toBe(recordPath);

    await tapReturn();
    const dialog = screen.getByTestId('unfinished-record-dialog');
    fireEvent.click(
      Array.from(dialog.querySelectorAll('button')).find(
        b => b.textContent === 'Return to your account'
      )!
    );
    await waitFor(() => expect(user()).toBe('ada'));
    await waitFor(() =>
      expect(
        Object.keys(redux.getState().auth.servers['server'].users)
      ).toEqual(['ada'])
    );
    expect(at()).toBe('/');
  });
});
