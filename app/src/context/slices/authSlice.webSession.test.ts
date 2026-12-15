// SPDX-License-Identifier: Apache-2.0
import {configureStore} from '@reduxjs/toolkit';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const {
  requestTokenRefresh,
  logoutServerSession,
  updateDatabaseCredentials,
  initialiseProjects,
} = vi.hoisted(() => ({
  requestTokenRefresh: vi.fn(),
  logoutServerSession: vi.fn(),
  updateDatabaseCredentials: vi.fn(() => ({
    type: 'projects/updateDatabaseCredentials/mock',
  })),
  initialiseProjects: vi.fn(() => ({
    type: 'projects/initialiseProjects/mock',
  })),
}));

vi.mock('../../buildconfig', () => ({
  IS_WEB_PLATFORM: true,
  config: {tokenRefreshWindowMs: 60000, tokenRefreshIntervalMs: 15000},
}));
vi.mock('../../utils/apiOperations/auth', () => ({
  requestTokenRefresh,
  logoutServerSession,
}));
vi.mock('../../utils/apiOperations/users', () => ({
  impersonateUser: vi.fn(),
  listUsers: vi.fn(),
}));
vi.mock('./projectSlice', () => ({
  default: (state = {servers: {}}) => state,
  updateDatabaseCredentials,
  initialiseProjects,
}));
vi.mock('../../users', () => ({
  parseToken: (token: string) => {
    const username = token.startsWith('bob-') ? 'bob' : 'ada';
    return {
      username,
      name: username === 'bob' ? 'Bob' : 'Ada',
      server: 'http://api',
      exp: 1_800_000_000,
      globalRoles: [],
      resourceRoles: [],
      token,
    };
  },
}));

import alertsReducer from './alertSlice';
import authReducer, {
  assignServerConnection,
  bootstrapWebSessions,
  refreshAllUsers,
  refreshToken,
  setActiveUser,
  setActiveUserAndRefreshProjects,
  stopImpersonation,
} from './authSlice';

const parsed = {
  username: 'ada',
  name: 'Ada',
  server: 'http://api',
  exp: 1_700_000_000,
  globalRoles: [],
  resourceRoles: [],
};

function makeStore() {
  return configureStore({
    reducer: {
      auth: authReducer,
      alerts: alertsReducer,
      projects: (state = {servers: {}}) => state,
    },
  });
}

function storeWithStaleConnection() {
  const store = makeStore();
  store.dispatch(
    assignServerConnection({
      serverId: 'srv',
      username: 'ada',
      token: '',
      parsedToken: parsed,
    })
  );
  return store;
}

const rejected = (status: number) =>
  Object.assign(new Error(`Status: ${status}`), {response: {status}});

describe('web auth session restore', () => {
  beforeEach(() => {
    requestTokenRefresh.mockReset();
    updateDatabaseCredentials.mockClear();
  });

  it('restores an access token and re-arms database credentials', async () => {
    requestTokenRefresh.mockResolvedValue({token: 'new-access'});
    const store = makeStore();
    store.dispatch(
      assignServerConnection({
        serverId: 'srv',
        username: 'ada',
        token: '',
        parsedToken: parsed,
      })
    );
    store.dispatch(setActiveUser({serverId: 'srv', username: 'ada'}));

    await store.dispatch(bootstrapWebSessions());

    const connection = store.getState().auth.servers.srv.users.ada;
    expect(connection.token).toBe('new-access');
    expect(connection.refreshToken).toBeUndefined();
    expect(JSON.stringify(connection)).not.toContain('refresh-secret');
    expect(requestTokenRefresh).toHaveBeenCalledWith('srv', 'ada', {
      username: 'ada',
    });
    expect(updateDatabaseCredentials).toHaveBeenCalledWith({
      serverId: 'srv',
      token: 'new-access',
    });
  });

  it('re-arms database credentials only for the active user on multi-account servers', async () => {
    requestTokenRefresh.mockImplementation(
      async (_serverId: string, username: string) => ({
        token: username === 'bob' ? 'bob-access' : 'ada-access',
      })
    );
    const store = makeStore();
    store.dispatch(
      assignServerConnection({
        serverId: 'srv',
        username: 'ada',
        token: '',
        parsedToken: parsed,
      })
    );
    store.dispatch(
      assignServerConnection({
        serverId: 'srv',
        username: 'bob',
        token: '',
        parsedToken: {...parsed, username: 'bob', name: 'Bob'},
        impersonatingUser: 'ada',
      })
    );
    store.dispatch(setActiveUser({serverId: 'srv', username: 'bob'}));
    updateDatabaseCredentials.mockClear();

    await store.dispatch(bootstrapWebSessions());

    expect(store.getState().auth.servers.srv.users.ada.token).toBe(
      'ada-access'
    );
    expect(store.getState().auth.servers.srv.users.bob.token).toBe(
      'bob-access'
    );
    expect(updateDatabaseCredentials).toHaveBeenCalledTimes(1);
    expect(updateDatabaseCredentials).toHaveBeenCalledWith({
      serverId: 'srv',
      token: 'bob-access',
    });
  });

  it('leaves the connection in place when the cookie refresh fails', async () => {
    requestTokenRefresh.mockRejectedValue(new Error('no cookie'));
    const store = makeStore();
    store.dispatch(
      assignServerConnection({
        serverId: 'srv',
        username: 'ada',
        token: '',
        parsedToken: parsed,
      })
    );

    await store.dispatch(refreshToken({serverId: 'srv', username: 'ada'}));

    const connection = store.getState().auth.servers.srv.users.ada;
    expect(connection).toBeDefined();
    expect(connection.token).toBe('');
    expect(connection.refreshToken).toBeUndefined();
    expect(updateDatabaseCredentials).not.toHaveBeenCalled();
    expect(store.getState().projects).toEqual({servers: {}});
  });
});

describe('web refresh scheduling', () => {
  beforeEach(() => {
    requestTokenRefresh.mockReset();
  });

  it('refreshes a connection with no token in memory even before expiry', async () => {
    requestTokenRefresh.mockResolvedValue({token: 'new-access'});
    const store = makeStore();
    store.dispatch(
      assignServerConnection({
        serverId: 'srv',
        username: 'ada',
        token: 'still-valid',
        parsedToken: {...parsed, exp: 4_000_000_000},
      })
    );
    await store.dispatch(refreshAllUsers());
    expect(requestTokenRefresh).not.toHaveBeenCalled();

    // What a browser reload rehydrates: the connection without its token.
    const {token: _token, ...withoutToken} =
      store.getState().auth.servers.srv.users.ada;
    const reloaded = configureStore({
      reducer: {
        auth: authReducer,
        alerts: alertsReducer,
        projects: (state = {servers: {}}) => state,
      },
      preloadedState: {
        auth: {
          ...store.getState().auth,
          servers: {srv: {users: {ada: withoutToken}}},
        },
      },
    });
    await reloaded.dispatch(refreshAllUsers());
    expect(requestTokenRefresh).toHaveBeenCalledTimes(1);
  });
});

describe('web sign-in-required warnings', () => {
  beforeEach(() => {
    requestTokenRefresh.mockReset();
  });

  it('warns once when the cookie is rejected, then stops refreshing', async () => {
    requestTokenRefresh.mockRejectedValue(rejected(400));
    const store = storeWithStaleConnection();

    await store.dispatch(bootstrapWebSessions());
    await store.dispatch(refreshAllUsers());
    await store.dispatch(refreshAllUsers());
    await store.dispatch(bootstrapWebSessions());

    expect(requestTokenRefresh).toHaveBeenCalledTimes(1);
    expect(store.getState().auth.servers.srv.users.ada.signInRequired).toBe(
      true
    );
    expect(store.getState().alerts.alerts).toHaveLength(1);
  });

  it('stays silent and keeps retrying while offline', async () => {
    requestTokenRefresh.mockRejectedValue(new TypeError('Failed to fetch'));
    const store = storeWithStaleConnection();

    await store.dispatch(refreshToken({serverId: 'srv', username: 'ada'}));
    await store.dispatch(refreshToken({serverId: 'srv', username: 'ada'}));

    expect(requestTokenRefresh).toHaveBeenCalledTimes(2);
    expect(
      store.getState().auth.servers.srv.users.ada.signInRequired
    ).toBeUndefined();
    expect(store.getState().alerts.alerts).toHaveLength(0);
  });

  it('stays silent on a server error', async () => {
    requestTokenRefresh.mockRejectedValue(rejected(503));
    const store = storeWithStaleConnection();

    await store.dispatch(refreshToken({serverId: 'srv', username: 'ada'}));

    expect(
      store.getState().auth.servers.srv.users.ada.signInRequired
    ).toBeUndefined();
    expect(store.getState().alerts.alerts).toHaveLength(0);
  });

  it('clears the flag when the user signs in again', async () => {
    requestTokenRefresh.mockRejectedValue(rejected(400));
    const store = storeWithStaleConnection();
    await store.dispatch(refreshToken({serverId: 'srv', username: 'ada'}));
    expect(store.getState().auth.servers.srv.users.ada.signInRequired).toBe(
      true
    );

    store.dispatch(
      assignServerConnection({
        serverId: 'srv',
        username: 'ada',
        token: 'fresh-access',
        parsedToken: parsed,
      })
    );

    expect(
      store.getState().auth.servers.srv.users.ada.signInRequired
    ).toBeUndefined();
  });
});

describe('web user switching and impersonation stop', () => {
  beforeEach(() => {
    requestTokenRefresh.mockReset();
    logoutServerSession.mockReset();
    updateDatabaseCredentials.mockClear();
    initialiseProjects.mockClear();
  });

  it('setActiveUserAndRefreshProjects refreshes the target cookie session before switching', async () => {
    requestTokenRefresh.mockResolvedValue({token: 'bob-fresh'});
    const store = makeStore();
    store.dispatch(
      assignServerConnection({
        serverId: 'srv',
        username: 'ada',
        token: 'ada-old',
        parsedToken: parsed,
      })
    );
    store.dispatch(
      assignServerConnection({
        serverId: 'srv',
        username: 'bob',
        token: '',
        parsedToken: {...parsed, username: 'bob', name: 'Bob'},
      })
    );
    store.dispatch(setActiveUser({serverId: 'srv', username: 'ada'}));
    updateDatabaseCredentials.mockClear();
    initialiseProjects.mockClear();

    await store.dispatch(
      setActiveUserAndRefreshProjects({serverId: 'srv', username: 'bob'})
    );

    expect(requestTokenRefresh).toHaveBeenCalledWith('srv', 'bob', {
      username: 'bob',
    });
    expect(store.getState().auth.activeUser?.username).toBe('bob');
    expect(store.getState().auth.activeUser?.token).toBe('bob-fresh');
    expect(updateDatabaseCredentials).toHaveBeenCalledWith({
      serverId: 'srv',
      token: 'bob-fresh',
    });
    expect(initialiseProjects).toHaveBeenCalledWith({serverId: 'srv'});
  });

  it('stopImpersonation logs out the impersonated cookie session, restores admin, and removes target', async () => {
    logoutServerSession.mockResolvedValue(undefined);
    requestTokenRefresh.mockResolvedValue({token: 'ada-restored'});
    const store = configureStore({
      reducer: {
        auth: authReducer,
        alerts: alertsReducer,
        projects: (state = {servers: {srv: {serverUrl: 'http://api.test'}}}) =>
          state,
      },
    });
    store.dispatch(
      assignServerConnection({
        serverId: 'srv',
        username: 'ada',
        token: '',
        parsedToken: parsed,
      })
    );
    store.dispatch(
      assignServerConnection({
        serverId: 'srv',
        username: 'bob',
        token: 'bob-imp-access',
        parsedToken: {...parsed, username: 'bob', name: 'Bob'},
        impersonatingUser: 'ada',
      })
    );
    store.dispatch(setActiveUser({serverId: 'srv', username: 'bob'}));
    updateDatabaseCredentials.mockClear();

    await store.dispatch(stopImpersonation());

    expect(logoutServerSession).toHaveBeenCalledWith({
      serverUrl: 'http://api.test',
      username: 'bob',
      accessToken: 'bob-imp-access',
    });
    expect(requestTokenRefresh).toHaveBeenCalledWith('srv', 'ada', {
      username: 'ada',
    });
    expect(store.getState().auth.activeUser?.username).toBe('ada');
    expect(store.getState().auth.activeUser?.token).toBe('ada-restored');
    expect(store.getState().auth.servers.srv.users.bob).toBeUndefined();
  });
});
