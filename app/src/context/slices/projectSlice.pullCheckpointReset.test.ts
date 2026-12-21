// SPDX-License-Identifier: Apache-2.0
import {
  COUCHDB_ROLES_PATH,
  encodeClaim,
  ProjectStatus,
  Role,
} from '@faims3/data-model';
import {configureStore} from '@reduxjs/toolkit';
import PouchDB from 'pouchdb-browser';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {config} from '../../buildconfig';
import {ATTACHMENT_FILTER_CONFIG} from './helpers/databaseHelpers';
import {
  computePouchPullCheckpointId,
  type PullCheckpointScope,
} from './helpers/pullCheckpointReset';
import {syncStateService} from './helpers/syncStateService';

const dbHelpersMocks = vi.hoisted(() => ({
  createLocalPouchDatabase: vi.fn(),
  createRemotePouchDbFromConnectionInfo: vi.fn(),
  createPouchDbReplication: vi.fn(),
  buildSyncId: vi.fn(
    ({localId, remoteId}: {localId: string; remoteId: string}) =>
      `${localId}->${remoteId}`
  ),
}));

const dbServiceMocks = vi.hoisted(() => ({
  getLocalDatabase: vi.fn(),
  getRemoteDatabase: vi.fn(),
  registerLocalDatabase: vi.fn(),
  registerRemoteDatabase: vi.fn(),
  registerSync: vi.fn(),
  closeAndRemoveSync: vi.fn(),
  closeAndRemoveRemoteDatabase: vi.fn(),
}));

vi.mock('../store', () => ({
  store: {
    getState: vi.fn(),
    dispatch: vi.fn(),
    subscribe: vi.fn(() => vi.fn()),
  },
}));

vi.mock('@faims3/data-model', async importOriginal => {
  const actual = await importOriginal<typeof import('@faims3/data-model')>();
  return {
    ...actual,
    couchInitialiser: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock('./helpers/databaseHelpers', async importOriginal => {
  const actual =
    await importOriginal<typeof import('./helpers/databaseHelpers')>();
  return {
    ...actual,
    createLocalPouchDatabase: dbHelpersMocks.createLocalPouchDatabase,
    createRemotePouchDbFromConnectionInfo:
      dbHelpersMocks.createRemotePouchDbFromConnectionInfo,
    createPouchDbReplication: dbHelpersMocks.createPouchDbReplication,
    buildSyncId: dbHelpersMocks.buildSyncId,
  };
});

vi.mock('./helpers/databaseService', () => ({
  databaseService: dbServiceMocks,
}));

import projectsReducer, {
  initialProjectState,
  rebuildDbs,
  reconcileDeferredPullCheckpoints,
  setSyncMode,
  startSyncingAttachments,
  stopSyncingAttachments,
  updateDatabaseCredentials,
  type ActivatedProject,
  type ProjectsState,
} from './projectSlice';

const SERVER_ID = 'server-a';
const PROJECT_ID = 'proj-1';
const PROXY_URL = 'http://proxy.example:5985';
const DB_NAME = `data-${PROJECT_ID}`;

function makeJwt(username: string, resourceRoles: string[]): string {
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({alg: 'none', typ: 'JWT'})}.${encode({
    sub: username,
    exp: Math.floor(Date.now() / 1000) + 3600,
    server: 'https://conductor.example',
    name: username,
    [COUCHDB_ROLES_PATH]: resourceRoles,
    resourceRoles,
    globalRoles: [],
  })}.`;
}

const guestJwt = (username = 'alice') =>
  makeJwt(username, [
    encodeClaim({resourceId: PROJECT_ID, claim: Role.PROJECT_GUEST}),
  ]);

const contributorJwt = (username = 'alice') =>
  makeJwt(username, [
    encodeClaim({resourceId: PROJECT_ID, claim: Role.PROJECT_CONTRIBUTOR}),
  ]);

function makeActivatedProject(
  overrides: {
    jwtToken?: string;
    syncMode?: 'none' | 'push' | 'pull' | 'both';
    isSyncingAttachments?: boolean;
    pullCheckpointScope?: PullCheckpointScope;
    pullCheckpointRemoteId?: string;
  } = {}
): ActivatedProject {
  const remoteDbId = `${PROXY_URL}/${DB_NAME}`;
  const syncMode = overrides.syncMode ?? 'both';
  return {
    projectId: PROJECT_ID,
    serverId: SERVER_ID,
    name: 'Test Project',
    description: 'desc',
    status: ProjectStatus.OPEN,
    uiSpecificationId: 'ui-1',
    isActivated: true,
    uiDefinition: {} as any,
    uiSpecProperties: {hash: 'h', schemaVersion: 1} as any,
    database: {
      localDbId: `local-${PROJECT_ID}`,
      syncMode,
      isSyncingAttachments: overrides.isSyncingAttachments ?? false,
      remote: {
        remoteDbId,
        syncId:
          syncMode === 'none'
            ? undefined
            : `local-${PROJECT_ID}->${remoteDbId}`,
        connectionConfiguration: {
          jwtToken: overrides.jwtToken ?? guestJwt('alice'),
          couchUrl: PROXY_URL,
          databaseName: DB_NAME,
        },
      },
      ...(overrides.pullCheckpointScope
        ? {pullCheckpointScope: overrides.pullCheckpointScope}
        : {}),
      ...(overrides.pullCheckpointRemoteId
        ? {pullCheckpointRemoteId: overrides.pullCheckpointRemoteId}
        : {}),
    },
  };
}

function makeProjectsState(project: ActivatedProject): ProjectsState {
  return {
    ...initialProjectState,
    servers: {
      [SERVER_ID]: {
        serverId: SERVER_ID,
        serverTitle: 'Test Server',
        serverUrl: 'https://conductor.example',
        couchDbUrl: PROXY_URL,
        shortCodePrefix: 'FAIMS',
        description: '',
        listed: {},
        activated: {[PROJECT_ID]: project},
      },
    },
  };
}

type TestMemoryDb = PouchDB.Database<any> & {id: () => Promise<string>};

const createdDbs: TestMemoryDb[] = [];
let dbCounter = 0;

function createMemoryDb(prefix: string): TestMemoryDb {
  const db = new PouchDB(`${prefix}-${Date.now()}-${++dbCounter}`, {
    adapter: 'memory',
  }) as TestMemoryDb;
  createdDbs.push(db);
  return db;
}

describe('projectSlice pull checkpoint reconciliation', () => {
  let localPouch: TestMemoryDb;
  let remotePouch: TestMemoryDb;
  const fakeReplication = {cancel: vi.fn()};

  beforeEach(() => {
    vi.clearAllMocks();
    syncStateService.clear();
    localPouch = createMemoryDb('slice-local');
    remotePouch = createMemoryDb('slice-remote');

    const localWrapper = {db: localPouch, name: `local-${PROJECT_ID}`};
    dbHelpersMocks.createLocalPouchDatabase.mockReturnValue(localWrapper);
    dbHelpersMocks.createRemotePouchDbFromConnectionInfo.mockImplementation(
      (cfg: {couchUrl: string; databaseName: string}) => ({
        db: remotePouch,
        id: `${cfg.couchUrl.replace(/\/$/, '')}/${cfg.databaseName}`,
      })
    );
    dbHelpersMocks.createPouchDbReplication.mockReturnValue(fakeReplication);
    dbServiceMocks.getLocalDatabase.mockReturnValue(localWrapper);
    dbServiceMocks.getRemoteDatabase.mockReturnValue(remotePouch);
  });

  afterEach(async () => {
    while (createdDbs.length > 0) {
      const db = createdDbs.pop()!;
      try {
        await db.destroy();
      } catch {
        /* ignore */
      }
    }
  });

  async function seedCheckpoints(srcId: string) {
    const targetId = await localPouch.id();
    const unfilteredId = computePouchPullCheckpointId({srcId, targetId});
    const filteredId = computePouchPullCheckpointId({
      srcId,
      targetId,
      filter: ATTACHMENT_FILTER_CONFIG.filter,
      view: ATTACHMENT_FILTER_CONFIG.view,
    });
    await localPouch.put({_id: unfilteredId, last_seq: '99-guest'});
    await localPouch.put({_id: filteredId, last_seq: '99-guest'});
    return {unfilteredId, filteredId};
  }

  it('clears pull checkpoints BEFORE recreating sync on guest -> contributor upgrade and lowers isPullCaughtUp', async () => {
    const remoteId = await remotePouch.id();
    const {unfilteredId, filteredId} = await seedCheckpoints(remoteId);

    // Mark pull as caught up from the prior guest sync
    syncStateService.recordPullPause(SERVER_ID, PROJECT_ID);
    expect(
      syncStateService.getSyncState(SERVER_ID, PROJECT_ID)?.isPullCaughtUp
    ).toBe(true);

    // Track call order: closeAndRemoveSync -> localPouch.remove -> createPouchDbReplication
    const removeSpy = vi.spyOn(localPouch, 'remove');

    const store = configureStore({
      reducer: {projects: projectsReducer},
      preloadedState: {
        projects: makeProjectsState(
          makeActivatedProject({
            jwtToken: guestJwt('alice'),
            pullCheckpointScope: {username: 'alice', canReadAll: false},
            pullCheckpointRemoteId: remoteId,
          })
        ),
      },
    });

    await store.dispatch(
      updateDatabaseCredentials({
        serverId: SERVER_ID,
        token: contributorJwt('alice'),
      })
    );

    const closeOrder =
      dbServiceMocks.closeAndRemoveSync.mock.invocationCallOrder[0];
    const removeOrders = removeSpy.mock.invocationCallOrder;
    const createOrder =
      dbHelpersMocks.createPouchDbReplication.mock.invocationCallOrder[0];
    expect(removeOrders).toHaveLength(2);
    expect(closeOrder).toBeLessThan(removeOrders[0]);
    expect(removeOrders[1]).toBeLessThan(createOrder);
    await expect(localPouch.get(unfilteredId)).rejects.toMatchObject({
      status: 404,
    });
    await expect(localPouch.get(filteredId)).rejects.toMatchObject({
      status: 404,
    });

    const dbState =
      store.getState().projects.servers[SERVER_ID].activated[PROJECT_ID]
        .database;
    expect(dbState.pullCheckpointScope).toEqual({
      username: 'alice',
      canReadAll: true,
    });
    expect(dbState.pullCheckpointRemoteId).toBe(remoteId);
    expect(
      syncStateService.getSyncState(SERVER_ID, PROJECT_ID)?.isPullCaughtUp
    ).toBe(false);
  });

  it('does NOT clear checkpoints or probe remote.info() on same-role token refresh', async () => {
    const remoteId = await remotePouch.id();
    const {unfilteredId, filteredId} = await seedCheckpoints(remoteId);
    const infoSpy = vi.spyOn(remotePouch, 'info');

    const store = configureStore({
      reducer: {projects: projectsReducer},
      preloadedState: {
        projects: makeProjectsState(
          makeActivatedProject({
            jwtToken: guestJwt('alice'),
            pullCheckpointScope: {username: 'alice', canReadAll: false},
            pullCheckpointRemoteId: remoteId,
          })
        ),
      },
    });

    await store.dispatch(
      updateDatabaseCredentials({
        serverId: SERVER_ID,
        token: guestJwt('alice'),
      })
    );

    expect(infoSpy).not.toHaveBeenCalled();
    await expect(localPouch.get(unfilteredId)).resolves.toMatchObject({
      last_seq: '99-guest',
    });
    await expect(localPouch.get(filteredId)).resolves.toMatchObject({
      last_seq: '99-guest',
    });
  });

  it('clears checkpoints even while offline on guest A -> guest B switch using cached pullCheckpointRemoteId', async () => {
    const cachedRemoteId = 'couch-uuid-offline-test-data-proj-1';
    const {unfilteredId, filteredId} = await seedCheckpoints(cachedRemoteId);

    const offlineRemote = {
      info: vi.fn().mockRejectedValue(new Error('offline')),
      id: vi.fn().mockResolvedValue('http://proxy.example:5985/data-proj-1/'),
    };
    dbHelpersMocks.createRemotePouchDbFromConnectionInfo.mockReturnValue({
      db: offlineRemote,
      id: `${PROXY_URL}/${DB_NAME}`,
    });

    const store = configureStore({
      reducer: {projects: projectsReducer},
      preloadedState: {
        projects: makeProjectsState(
          makeActivatedProject({
            jwtToken: guestJwt('alice'),
            pullCheckpointScope: {username: 'alice', canReadAll: false},
            pullCheckpointRemoteId: cachedRemoteId,
          })
        ),
      },
    });

    await store.dispatch(
      updateDatabaseCredentials({
        serverId: SERVER_ID,
        token: guestJwt('bob'),
      })
    );

    await expect(localPouch.get(unfilteredId)).rejects.toMatchObject({
      status: 404,
    });
    await expect(localPouch.get(filteredId)).rejects.toMatchObject({
      status: 404,
    });
    expect(
      store.getState().projects.servers[SERVER_ID].activated[PROJECT_ID]
        .database.pullCheckpointScope
    ).toEqual({username: 'bob', canReadAll: false});
  });

  it('handles contributor -> guest -> contributor round-trip by recording downgrade and resetting on re-upgrade', async () => {
    const remoteId = await remotePouch.id();
    const {unfilteredId, filteredId} = await seedCheckpoints(remoteId);

    const store = configureStore({
      reducer: {projects: projectsReducer},
      preloadedState: {
        projects: makeProjectsState(
          makeActivatedProject({
            jwtToken: contributorJwt('alice'),
            pullCheckpointScope: {username: 'alice', canReadAll: true},
            pullCheckpointRemoteId: remoteId,
          })
        ),
      },
    });

    // Step 1: downgrade contributor -> guest (checkpoints stay, scope updates)
    await store.dispatch(
      updateDatabaseCredentials({
        serverId: SERVER_ID,
        token: guestJwt('alice'),
      })
    );
    await expect(localPouch.get(unfilteredId)).resolves.toBeDefined();
    expect(
      store.getState().projects.servers[SERVER_ID].activated[PROJECT_ID]
        .database.pullCheckpointScope
    ).toEqual({username: 'alice', canReadAll: false});

    // Step 2: re-upgrade guest -> contributor (checkpoints MUST be cleared now)
    await store.dispatch(
      updateDatabaseCredentials({
        serverId: SERVER_ID,
        token: contributorJwt('alice'),
      })
    );
    await expect(localPouch.get(unfilteredId)).rejects.toMatchObject({
      status: 404,
    });
    await expect(localPouch.get(filteredId)).rejects.toMatchObject({
      status: 404,
    });
    expect(
      store.getState().projects.servers[SERVER_ID].activated[PROJECT_ID]
        .database.pullCheckpointScope
    ).toEqual({username: 'alice', canReadAll: true});
  });

  it('defers when offline without cached remote ID, then completes reset during online rebuildDbs', async () => {
    const realRemoteId = await remotePouch.id();
    const {unfilteredId, filteredId} = await seedCheckpoints(realRemoteId);

    // Offline during credential update (and no cachedRemotePouchId from legacy state)
    const offlineRemote = {
      info: vi.fn().mockRejectedValue(new Error('offline')),
      id: vi.fn().mockResolvedValue('http://proxy.example:5985/data-proj-1/'),
    };
    dbHelpersMocks.createRemotePouchDbFromConnectionInfo.mockReturnValueOnce({
      db: offlineRemote,
      id: `${PROXY_URL}/${DB_NAME}`,
    });

    const store = configureStore({
      reducer: {projects: projectsReducer},
      preloadedState: {
        projects: makeProjectsState(
          makeActivatedProject({
            jwtToken: guestJwt('alice'),
            pullCheckpointScope: {username: 'alice', canReadAll: false},
            pullCheckpointRemoteId: undefined,
          })
        ),
      },
    });

    await store.dispatch(
      updateDatabaseCredentials({
        serverId: SERVER_ID,
        token: contributorJwt('alice'),
      })
    );

    // Scope stayed as guest (deferred) while the new contributor JWT was stored
    const afterOffline =
      store.getState().projects.servers[SERVER_ID].activated[PROJECT_ID]
        .database;
    expect(afterOffline.pullCheckpointScope).toEqual({
      username: 'alice',
      canReadAll: false,
    });
    await expect(localPouch.get(unfilteredId)).resolves.toBeDefined();

    // Next boot online: rebuildDbs retries, clears both checkpoints, updates Redux
    await rebuildDbs(store.getState().projects, store.dispatch);

    await expect(localPouch.get(unfilteredId)).rejects.toMatchObject({
      status: 404,
    });
    await expect(localPouch.get(filteredId)).rejects.toMatchObject({
      status: 404,
    });
    const afterBoot =
      store.getState().projects.servers[SERVER_ID].activated[PROJECT_ID]
        .database;
    expect(afterBoot.pullCheckpointScope).toEqual({
      username: 'alice',
      canReadAll: true,
    });
    expect(afterBoot.pullCheckpointRemoteId).toBe(realRemoteId);
  });

  it('setSyncMode clears deferred stale checkpoints when enabling pull (push -> both)', async () => {
    const remoteId = await remotePouch.id();
    const {unfilteredId, filteredId} = await seedCheckpoints(remoteId);

    const store = configureStore({
      reducer: {projects: projectsReducer},
      preloadedState: {
        projects: makeProjectsState(
          makeActivatedProject({
            jwtToken: contributorJwt('alice'),
            syncMode: 'push',
            pullCheckpointScope: {username: 'alice', canReadAll: false},
            pullCheckpointRemoteId: remoteId,
          })
        ),
      },
    });

    await store.dispatch(
      setSyncMode({
        serverId: SERVER_ID,
        projectId: PROJECT_ID,
        syncMode: 'both',
      })
    );

    await expect(localPouch.get(unfilteredId)).rejects.toMatchObject({
      status: 404,
    });
    await expect(localPouch.get(filteredId)).rejects.toMatchObject({
      status: 404,
    });
    expect(
      store.getState().projects.servers[SERVER_ID].activated[PROJECT_ID]
        .database.pullCheckpointScope
    ).toEqual({username: 'alice', canReadAll: true});
  });

  it('startSyncingAttachments and stopSyncingAttachments preserve pullCheckpointScope and pullCheckpointRemoteId', () => {
    const scope = {username: 'alice', canReadAll: true};
    const remoteId = 'couch-uuid-preserve-data-proj-1';

    const store = configureStore({
      reducer: {projects: projectsReducer},
      preloadedState: {
        projects: makeProjectsState(
          makeActivatedProject({
            jwtToken: contributorJwt('alice'),
            pullCheckpointScope: scope,
            pullCheckpointRemoteId: remoteId,
          })
        ),
      },
    });

    store.dispatch(
      startSyncingAttachments({serverId: SERVER_ID, projectId: PROJECT_ID})
    );
    expect(
      store.getState().projects.servers[SERVER_ID].activated[PROJECT_ID]
        .database.pullCheckpointScope
    ).toEqual(scope);
    expect(
      store.getState().projects.servers[SERVER_ID].activated[PROJECT_ID]
        .database.pullCheckpointRemoteId
    ).toBe(remoteId);

    store.dispatch(
      stopSyncingAttachments({serverId: SERVER_ID, projectId: PROJECT_ID})
    );
    expect(
      store.getState().projects.servers[SERVER_ID].activated[PROJECT_ID]
        .database.pullCheckpointScope
    ).toEqual(scope);
    expect(
      store.getState().projects.servers[SERVER_ID].activated[PROJECT_ID]
        .database.pullCheckpointRemoteId
    ).toBe(remoteId);
  });

  it('reconcileDeferredPullCheckpoints is a pure in-memory no-op when no reset is pending', async () => {
    const remoteId = await remotePouch.id();
    const infoSpy = vi.spyOn(remotePouch, 'info');

    const store = configureStore({
      reducer: {projects: projectsReducer},
      preloadedState: {
        projects: makeProjectsState(
          makeActivatedProject({
            jwtToken: contributorJwt('alice'),
            pullCheckpointScope: {username: 'alice', canReadAll: true},
            pullCheckpointRemoteId: remoteId,
          })
        ),
      },
    });

    await store.dispatch(reconcileDeferredPullCheckpoints());

    expect(dbServiceMocks.getLocalDatabase).not.toHaveBeenCalled();
    expect(dbServiceMocks.closeAndRemoveSync).not.toHaveBeenCalled();
    expect(
      dbHelpersMocks.createRemotePouchDbFromConnectionInfo
    ).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it('reconcileDeferredPullCheckpoints resumes an offline-deferred reset on reconnect and then no-ops', async () => {
    const realRemoteId = await remotePouch.id();
    const {unfilteredId, filteredId} = await seedCheckpoints(realRemoteId);

    const store = configureStore({
      reducer: {projects: projectsReducer},
      preloadedState: {
        projects: makeProjectsState(
          makeActivatedProject({
            // Upgraded contributor JWT is stored, while scope is still guest
            // because the earlier reset was deferred while offline.
            jwtToken: contributorJwt('alice'),
            pullCheckpointScope: {username: 'alice', canReadAll: false},
            pullCheckpointRemoteId: undefined,
          })
        ),
      },
    });

    await store.dispatch(reconcileDeferredPullCheckpoints());

    await expect(localPouch.get(unfilteredId)).rejects.toMatchObject({
      status: 404,
    });
    await expect(localPouch.get(filteredId)).rejects.toMatchObject({
      status: 404,
    });
    expect(dbServiceMocks.closeAndRemoveSync).toHaveBeenCalledTimes(1);
    expect(dbHelpersMocks.createPouchDbReplication).toHaveBeenCalledTimes(1);
    expect(
      store.getState().projects.servers[SERVER_ID].activated[PROJECT_ID]
        .database.pullCheckpointScope
    ).toEqual({username: 'alice', canReadAll: true});
    expect(
      store.getState().projects.servers[SERVER_ID].activated[PROJECT_ID]
        .database.pullCheckpointRemoteId
    ).toBe(realRemoteId);

    // Subsequent 'online' event is a pure in-memory no-op
    vi.clearAllMocks();
    await store.dispatch(reconcileDeferredPullCheckpoints());
    expect(dbServiceMocks.getLocalDatabase).not.toHaveBeenCalled();
    expect(dbServiceMocks.closeAndRemoveSync).not.toHaveBeenCalled();
  });

  it('skips checkpoint clearing and deferred online reconcile when restartSyncCheckpointOnAuthUpgrade is false', async () => {
    const remoteId = await remotePouch.id();
    const {unfilteredId, filteredId} = await seedCheckpoints(remoteId);
    const infoSpy = vi.spyOn(remotePouch, 'info');
    const prevFlag = config.restartSyncCheckpointOnAuthUpgrade;
    (
      config as {restartSyncCheckpointOnAuthUpgrade: boolean}
    ).restartSyncCheckpointOnAuthUpgrade = false;

    try {
      const store = configureStore({
        reducer: {projects: projectsReducer},
        preloadedState: {
          projects: makeProjectsState(
            makeActivatedProject({
              jwtToken: guestJwt('alice'),
              pullCheckpointScope: {username: 'alice', canReadAll: false},
              pullCheckpointRemoteId: remoteId,
            })
          ),
        },
      });

      await store.dispatch(
        updateDatabaseCredentials({
          serverId: SERVER_ID,
          token: contributorJwt('alice'),
        })
      );

      expect(infoSpy).not.toHaveBeenCalled();
      await expect(localPouch.get(unfilteredId)).resolves.toMatchObject({
        last_seq: '99-guest',
      });
      await expect(localPouch.get(filteredId)).resolves.toMatchObject({
        last_seq: '99-guest',
      });

      vi.clearAllMocks();
      await store.dispatch(reconcileDeferredPullCheckpoints());
      expect(dbServiceMocks.getLocalDatabase).not.toHaveBeenCalled();
      expect(dbServiceMocks.closeAndRemoveSync).not.toHaveBeenCalled();
    } finally {
      (
        config as {restartSyncCheckpointOnAuthUpgrade: boolean}
      ).restartSyncCheckpointOnAuthUpgrade = prevFlag;
    }
  });

  it('serialises concurrent reconcileDeferredPullCheckpoints and updateDatabaseCredentials without stale overwrites', async () => {
    const realRemoteId = await remotePouch.id();
    const {unfilteredId, filteredId} = await seedCheckpoints(realRemoteId);
    const staleToken = contributorJwt('alice');
    const freshToken = makeJwt('alice-fresh', [
      encodeClaim({resourceId: PROJECT_ID, claim: Role.PROJECT_CONTRIBUTOR}),
    ]);

    let releaseFirstInfo!: () => void;
    let firstInfoStarted!: () => void;
    const firstInfoStartedPromise = new Promise<void>(resolve => {
      firstInfoStarted = resolve;
    });

    const slowStaleRemote = {
      closed: false,
      close: vi.fn(async function (this: {closed: boolean}) {
        this.closed = true;
      }),
      info: vi.fn(async () => {
        firstInfoStarted();
        await new Promise<void>(resolve => {
          releaseFirstInfo = resolve;
        });
        // Simulate expired stale token failing with 401
        throw new Error('401 Unauthorized');
      }),
      id: vi.fn().mockResolvedValue(realRemoteId),
    };

    const freshRemote = {
      closed: false,
      close: vi.fn(async function (this: {closed: boolean}) {
        this.closed = true;
      }),
      info: vi.fn().mockResolvedValue({db_name: DB_NAME}),
      id: vi.fn().mockResolvedValue(realRemoteId),
    };

    let activeRemote: typeof slowStaleRemote | undefined;
    dbServiceMocks.registerRemoteDatabase.mockImplementation(
      async (_id: string, db: typeof slowStaleRemote) => {
        activeRemote = db;
      }
    );
    dbServiceMocks.closeAndRemoveRemoteDatabase.mockImplementation(async () => {
      if (activeRemote) {
        await activeRemote.close();
        activeRemote = undefined;
      }
    });

    dbHelpersMocks.createRemotePouchDbFromConnectionInfo.mockImplementation(
      (cfg: {jwtToken: string; couchUrl: string; databaseName: string}) => ({
        db: cfg.jwtToken === freshToken ? freshRemote : slowStaleRemote,
        id: `${cfg.couchUrl.replace(/\/$/, '')}/${cfg.databaseName}`,
      })
    );

    const store = configureStore({
      reducer: {projects: projectsReducer},
      preloadedState: {
        projects: makeProjectsState(
          makeActivatedProject({
            jwtToken: staleToken,
            pullCheckpointScope: {username: 'alice', canReadAll: false},
            pullCheckpointRemoteId: undefined,
          })
        ),
      },
    });

    // Start deferred reconcile first (blocks on slow stale remote.info()),
    // then fire concurrent updateDatabaseCredentials with the refreshed token.
    const deferredPromise = store.dispatch(reconcileDeferredPullCheckpoints());
    await firstInfoStartedPromise;
    const credUpdatePromise = store.dispatch(
      updateDatabaseCredentials({serverId: SERVER_ID, token: freshToken})
    );

    // While deferred reconcile holds the per-project lock, the fresh remote
    // must NOT have been created or closed slowStaleRemote yet.
    await Promise.resolve();
    await Promise.resolve();
    expect(slowStaleRemote.closed).toBe(false);
    expect(freshRemote.info).not.toHaveBeenCalled();

    releaseFirstInfo();
    await Promise.all([deferredPromise, credUpdatePromise]);

    // Checkpoints were cleared by the queued fresh-JWT rebind, active remote
    // is the fresh (open) remote, and Redux holds the fresh token + scope.
    await expect(localPouch.get(unfilteredId)).rejects.toMatchObject({
      status: 404,
    });
    await expect(localPouch.get(filteredId)).rejects.toMatchObject({
      status: 404,
    });
    expect(activeRemote).toBe(freshRemote);
    expect(freshRemote.closed).toBe(false);

    const lastReplicationArg =
      dbHelpersMocks.createPouchDbReplication.mock.calls.at(-1)?.[0];
    expect(lastReplicationArg.remoteDb).toBe(freshRemote);

    const finalDb =
      store.getState().projects.servers[SERVER_ID].activated[PROJECT_ID]
        .database;
    expect(finalDb.remote.connectionConfiguration.jwtToken).toBe(freshToken);
    expect(finalDb.pullCheckpointScope).toEqual({
      username: 'alice-fresh',
      canReadAll: true,
    });
    expect(finalDb.pullCheckpointRemoteId).toBe(realRemoteId);
  });

  it('skips redundant rebind when updateDatabaseCredentials resolves the deferred reset while reconcileDeferredPullCheckpoints is queued', async () => {
    const realRemoteId = await remotePouch.id();
    await seedCheckpoints(realRemoteId);
    const freshToken = contributorJwt('alice');

    let releaseFirstInfo!: () => void;
    let firstInfoStarted!: () => void;
    const firstInfoStartedPromise = new Promise<void>(resolve => {
      firstInfoStarted = resolve;
    });

    const originalInfo = remotePouch.info.bind(remotePouch);
    vi.spyOn(remotePouch, 'info').mockImplementationOnce(async () => {
      firstInfoStarted();
      await new Promise<void>(resolve => {
        releaseFirstInfo = resolve;
      });
      return originalInfo();
    });

    const store = configureStore({
      reducer: {projects: projectsReducer},
      preloadedState: {
        projects: makeProjectsState(
          makeActivatedProject({
            jwtToken: freshToken,
            pullCheckpointScope: {username: 'alice', canReadAll: false},
            pullCheckpointRemoteId: undefined,
          })
        ),
      },
    });

    const credPromise = store.dispatch(
      updateDatabaseCredentials({serverId: SERVER_ID, token: freshToken})
    );
    await firstInfoStartedPromise;
    const deferredPromise = store.dispatch(reconcileDeferredPullCheckpoints());

    releaseFirstInfo();
    await Promise.all([credPromise, deferredPromise]);

    // Only updateDatabaseCredentials should have created a replication handle;
    // reconcileDeferredPullCheckpoints saw the updated scope inside the lock
    // and bailed out without re-opening or cancelling sync.
    expect(dbHelpersMocks.createPouchDbReplication).toHaveBeenCalledTimes(1);
    expect(
      dbHelpersMocks.createRemotePouchDbFromConnectionInfo
    ).toHaveBeenCalledTimes(1);
  });
});
