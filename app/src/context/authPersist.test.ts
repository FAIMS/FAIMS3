// SPDX-License-Identifier: Apache-2.0
import {configureStore, type Reducer} from '@reduxjs/toolkit';
import {persistReducer, persistStore, type Storage} from 'redux-persist';
import {describe, expect, it, vi} from 'vitest';
import {buildAuthPersistConfig} from './authPersist';
import type {AuthState} from './slices/authSlice';

const SECRET_ACCESS = 'access-secret-do-not-persist';
const SECRET_REFRESH = 'refresh-secret-do-not-persist';

const parsedToken = {
  username: 'ada',
  name: 'Ada',
  server: 'http://api',
  exp: 1_700_000_000,
  globalRoles: [],
  resourceRoles: [],
};

function signedInState(): AuthState {
  return {
    isAuthenticated: true,
    refreshError: undefined,
    activeUser: {
      serverId: 'srv',
      username: 'ada',
      token: SECRET_ACCESS,
      parsedToken,
      expiresAt: 1_700_000_000,
    },
    servers: {
      srv: {
        users: {
          ada: {
            token: SECRET_ACCESS,
            refreshToken: SECRET_REFRESH,
            parsedToken,
            expiresAt: 1_700_000_000,
            impersonatingUser: 'admin',
          },
        },
      },
    },
  };
}

function memoryStorage(initial?: Record<string, string>) {
  const data = new Map<string, string>(Object.entries(initial ?? {}));
  const storage: Storage = {
    getItem: async (key: string) => data.get(key) ?? null,
    setItem: async (key: string, value: string) => void data.set(key, value),
    removeItem: async (key: string) => void data.delete(key),
  };
  return {data, storage};
}

/** Runs the real persist pipeline and returns what was written to storage. */
async function persistThrough(isWeb: boolean, state: AuthState) {
  const {data, storage} = memoryStorage();
  const reducer: Reducer<AuthState> = (current = state) => current;
  const store = configureStore({
    reducer: {
      auth: persistReducer(buildAuthPersistConfig(isWeb, storage), reducer),
    },
    middleware: getDefault => getDefault({serializableCheck: false}),
  });
  const persistor = persistStore(store);
  await vi.waitFor(() => expect(persistor.getState().bootstrapped).toBe(true));
  store.dispatch({type: 'test/poke'});
  await persistor.flush();
  return data.get('persist:auth') ?? '';
}

/** Rehydrates an empty initial state from a previously written blob. */
async function rehydrateFrom(isWeb: boolean, written: string) {
  const {storage} = memoryStorage({'persist:auth': written});
  const initial: AuthState = {
    servers: {},
    activeUser: undefined,
    isAuthenticated: false,
    refreshError: undefined,
  };
  const reducer: Reducer<AuthState> = (current = initial) => current;
  const store = configureStore({
    reducer: {
      auth: persistReducer(buildAuthPersistConfig(isWeb, storage), reducer),
    },
    middleware: getDefault => getDefault({serializableCheck: false}),
  });
  const persistor = persistStore(store);
  await vi.waitFor(() => expect(persistor.getState().bootstrapped).toBe(true));
  return store.getState().auth as AuthState;
}

describe('browser auth persistence', () => {
  it('writes no access or refresh token to storage', async () => {
    const written = await persistThrough(true, signedInState());
    expect(written).not.toBe('');
    expect(written).not.toContain(SECRET_ACCESS);
    expect(written).not.toContain(SECRET_REFRESH);
    expect(written).not.toContain('isAuthenticated');
  });

  it('keeps non-secret connection metadata across a reload', async () => {
    const written = await persistThrough(true, signedInState());
    const restored = await rehydrateFrom(true, written);

    const ada = restored.servers.srv.users.ada;
    expect(ada.token).toBeUndefined();
    expect(ada.refreshToken).toBeUndefined();
    expect(ada.parsedToken.username).toBe('ada');
    expect(ada.expiresAt).toBe(1_700_000_000);
    expect(ada.impersonatingUser).toBe('admin');
    expect(restored.activeUser?.username).toBe('ada');
    expect(restored.activeUser?.token).toBeUndefined();
    expect(restored.isAuthenticated).toBe(false);
  });
});

describe('native auth persistence', () => {
  it('keeps the persist config to key and storage only', () => {
    const native = buildAuthPersistConfig(false);
    expect(Object.keys(native).sort()).toEqual(['key', 'storage']);
    expect(native.key).toBe('auth');
  });

  it('still persists the token pair', async () => {
    const written = await persistThrough(false, signedInState());
    expect(written).toContain(SECRET_ACCESS);
    expect(written).toContain(SECRET_REFRESH);
  });
});
