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

import authReducer, {
  assignServerConnection,
  bootstrapWebSessions,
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
    reducer: {auth: authReducer, projects: (state = {servers: {}}) => state},
  });
}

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
