// SPDX-License-Identifier: Apache-2.0
import {describe, expect, it} from 'vitest';
import {buildAuthPersistConfig, stripAuthCredentials} from './authPersist';
import type {AuthState} from './slices/authSlice';

const SECRET_ACCESS = 'access-secret-do-not-persist';
const SECRET_REFRESH = 'refresh-secret-do-not-persist';

function legacyState(): AuthState {
  return {
    isAuthenticated: true,
    refreshError: undefined,
    activeUser: {
      serverId: 'srv',
      username: 'ada',
      token: SECRET_ACCESS,
      parsedToken: {
        username: 'ada',
        name: 'Ada',
        server: 'http://api',
        exp: 1_700_000_000,
        globalRoles: [],
        resourceRoles: [],
      },
      expiresAt: 1_700_000_000,
    },
    servers: {
      srv: {
        users: {
          ada: {
            token: SECRET_ACCESS,
            refreshToken: SECRET_REFRESH,
            parsedToken: {
              username: 'ada',
              name: 'Ada',
              server: 'http://api',
              exp: 1_700_000_000,
              globalRoles: [],
              resourceRoles: [],
            },
            expiresAt: 1_700_000_000,
            impersonatingUser: 'admin',
          },
        },
      },
    },
  };
}

describe('browser auth persistence', () => {
  it('strips access and refresh tokens before write', () => {
    const stripped = stripAuthCredentials(legacyState());
    const serialised = JSON.stringify(stripped);
    expect(serialised).not.toContain(SECRET_ACCESS);
    expect(serialised).not.toContain(SECRET_REFRESH);
    expect(stripped.servers.srv.users.ada.token).toBe('');
    expect(stripped.servers.srv.users.ada.refreshToken).toBeUndefined();
    expect(stripped.servers.srv.users.ada.parsedToken.username).toBe('ada');
    expect(stripped.servers.srv.users.ada.impersonatingUser).toBe('admin');
    expect(stripped.activeUser?.username).toBe('ada');
    expect(stripped.activeUser?.token).toBe('');
  });

  it('keeps the native persist config to key and storage only', () => {
    const native = buildAuthPersistConfig(false);
    expect(Object.keys(native).sort()).toEqual(['key', 'storage']);
    expect(native.key).toBe('auth');
  });

  it('adds only the credential strip to the web persist config', () => {
    const web = buildAuthPersistConfig(true);
    expect(Object.keys(web).sort()).toEqual(['key', 'storage', 'transforms']);
    expect(web.key).toBe('auth');
  });
});
