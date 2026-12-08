// SPDX-License-Identifier: Apache-2.0
import {configureStore} from '@reduxjs/toolkit';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const {requestTokenRefresh, updateDatabaseCredentials} = vi.hoisted(() => ({
  requestTokenRefresh: vi.fn(),
  updateDatabaseCredentials: vi.fn(() => ({
    type: 'projects/updateDatabaseCredentials/mock',
  })),
}));

vi.mock('../../buildconfig', () => ({
  IS_WEB_PLATFORM: true,
  config: {tokenRefreshWindowMs: 60000, tokenRefreshIntervalMs: 15000},
}));
vi.mock('../../utils/apiOperations/auth', () => ({
  requestTokenRefresh,
  logoutServerSession: vi.fn(),
}));
vi.mock('../../utils/apiOperations/users', () => ({
  impersonateUser: vi.fn(),
  listUsers: vi.fn(),
}));
vi.mock('./projectSlice', () => ({
  default: (state = {servers: {}}) => state,
  updateDatabaseCredentials,
  initialiseProjects: () => ({type: 'projects/initialiseProjects/mock'}),
}));
vi.mock('../../users', () => ({
  parseToken: (token: string) => ({
    username: 'ada',
    name: 'Ada',
    server: 'http://api',
    exp: 1_800_000_000,
    globalRoles: [],
    resourceRoles: [],
    token,
  }),
}));

import alertsReducer from './alertSlice';
import authReducer, {
  assignServerConnection,
  bootstrapWebSessions,
  refreshAllUsers,
  refreshToken,
  setActiveUser,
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
