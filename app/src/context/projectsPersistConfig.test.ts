// SPDX-License-Identifier: Apache-2.0
import {configureStore, type Reducer} from '@reduxjs/toolkit';
import {persistReducer, persistStore, type Storage} from 'redux-persist';
import {describe, expect, it, vi} from 'vitest';
import {
  stripProjectCredentials,
  stripProjectCredentialsOnWrite,
} from './projectsPersistConfig';
import type {ServerIdToServerMap} from './slices/projectSlice';

const SECRET_ACCESS = 'couch-access-do-not-persist';

function serversWithActivatedProject(): ServerIdToServerMap {
  return {
    srv: {
      serverId: 'srv',
      serverUrl: 'http://api',
      serverTitle: 'Server',
      couchDbUrl: 'http://couch',
      shortCodePrefix: 'FAIMS',
      description: '',
      listed: {},
      activated: {
        p1: {
          projectId: 'p1',
          serverId: 'srv',
          name: 'Survey',
          isActivated: true,
          database: {
            localDbId: 'local-p1',
            remote: {
              remoteDbId: 'http://couch/data-p1',
              syncId: 'sync-p1',
              connectionConfiguration: {
                jwtToken: SECRET_ACCESS,
                couchUrl: 'http://couch',
                databaseName: 'data-p1',
              },
            },
          },
        },
      },
    } as unknown as ServerIdToServerMap[string],
  };
}

describe('browser projects persistence', () => {
  it('drops the CouchDB token and keeps the connection details', () => {
    const stripped = stripProjectCredentials(serversWithActivatedProject());
    const remote = stripped.srv.activated.p1.database.remote;
    expect(JSON.stringify(stripped)).not.toContain(SECRET_ACCESS);
    expect(remote.connectionConfiguration).toEqual({
      couchUrl: 'http://couch',
      databaseName: 'data-p1',
    });
    expect(remote.remoteDbId).toBe('http://couch/data-p1');
    expect(stripped.srv.serverUrl).toBe('http://api');
  });

  it('writes no CouchDB token through redux-persist', async () => {
    const data = new Map<string, string>();
    const storage: Storage = {
      getItem: async (key: string) => data.get(key) ?? null,
      setItem: async (key: string, value: string) => void data.set(key, value),
      removeItem: async (key: string) => void data.delete(key),
    };
    const initial = {
      servers: serversWithActivatedProject(),
      isInitialised: true,
    };
    const reducer: Reducer<typeof initial> = (state = initial) => state;
    const store = configureStore({
      reducer: {
        projects: persistReducer(
          {
            key: 'projects',
            storage,
            transforms: [stripProjectCredentialsOnWrite],
          },
          reducer
        ),
      },
      middleware: getDefault => getDefault({serializableCheck: false}),
    });
    const persistor = persistStore(store);
    await vi.waitFor(() =>
      expect(persistor.getState().bootstrapped).toBe(true)
    );
    store.dispatch({type: 'test/poke'});
    await persistor.flush();

    const written = data.get('persist:projects') ?? '';
    expect(written).toContain('data-p1');
    expect(written).not.toContain(SECRET_ACCESS);
  });
});
