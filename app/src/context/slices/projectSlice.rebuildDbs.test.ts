// SPDX-License-Identifier: Apache-2.0
import {ProjectStatus} from '@faims3/data-model';
import {configureStore} from '@reduxjs/toolkit';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const {
  createLocalPouchDatabase,
  createRemotePouchDbFromConnectionInfo,
  createPouchDbReplication,
  registerLocalDatabase,
  registerRemoteDatabase,
  registerSync,
  getLocalDatabase,
  getRemoteDatabase,
  closeAndRemoveSync,
  closeAndRemoveRemoteDatabase,
  couchInitialiser,
} = vi.hoisted(() => ({
  createLocalPouchDatabase: vi.fn(),
  createRemotePouchDbFromConnectionInfo: vi.fn(),
  createPouchDbReplication: vi.fn(),
  registerLocalDatabase: vi.fn(),
  registerRemoteDatabase: vi.fn(),
  registerSync: vi.fn(),
  getLocalDatabase: vi.fn(),
  getRemoteDatabase: vi.fn(),
  closeAndRemoveSync: vi.fn(),
  closeAndRemoveRemoteDatabase: vi.fn(),
  couchInitialiser: vi.fn(),
}));

vi.mock('../store', () => ({
  store: {
    getState: vi.fn(),
    dispatch: vi.fn(),
    subscribe: vi.fn(() => vi.fn()),
  },
}));

vi.mock('./helpers/databaseHelpers', async importOriginal => {
  const actual =
    await importOriginal<typeof import('./helpers/databaseHelpers')>();
  return {
    ...actual,
    createLocalPouchDatabase,
    createRemotePouchDbFromConnectionInfo,
    createPouchDbReplication,
  };
});

vi.mock('./helpers/databaseService', () => ({
  databaseService: {
    registerLocalDatabase,
    registerRemoteDatabase,
    registerSync,
    getLocalDatabase,
    getRemoteDatabase,
    closeAndRemoveSync,
    closeAndRemoveRemoteDatabase,
  },
}));

vi.mock('@faims3/data-model', async importOriginal => {
  const actual = await importOriginal<typeof import('@faims3/data-model')>();
  return {
    ...actual,
    couchInitialiser,
  };
});

import type {SyncMode} from '../../sync/syncMode';
import {syncStateService} from './helpers/syncStateService';
import projectReducer, {
  ActivatedProject,
  markUnauthenticatedReplications,
  ProjectsState,
  rebuildDbs,
  setSyncMode,
  startSyncingAttachments,
  stopSyncingAttachments,
  updateDatabaseCredentials,
} from './projectSlice';

function makeActivatedProject({
  projectId,
  serverId = 'srv-1',
  jwtToken,
  syncMode = 'both',
  syncId = `${serverId}_${projectId}_data-https://couch.example/data-${projectId}`,
  isSyncingAttachments = true,
}: {
  projectId: string;
  serverId?: string;
  jwtToken?: string;
  syncMode?: SyncMode;
  syncId?: string | undefined;
  isSyncingAttachments?: boolean;
}): ActivatedProject {
  const remoteDbId = `https://couch.example/data-${projectId}`;
  return {
    projectId,
    serverId,
    isActivated: true,
    uiSpecificationId: `${serverId}-${projectId}-spec`,
    uiDefinition: {
      uiSpec: {
        fields: {},
        views: {},
        viewsets: {},
        visible_types: [],
      },
      uiSpecProperties: {hash: 'h1'},
    },
    information: {
      name: projectId,
      status: ProjectStatus.OPEN,
    },
    database: {
      localDbId: `${serverId}_${projectId}_data`,
      syncMode,
      isSyncingAttachments,
      remote: {
        remoteDbId,
        syncId,
        connectionConfiguration: {
          couchUrl: 'https://couch.example',
          databaseName: `data-${projectId}`,
          ...(jwtToken ? {jwtToken} : {}),
        },
      },
    },
  };
}

function makeProjectsState(
  activated: Record<string, ActivatedProject>
): ProjectsState {
  return {
    isInitialised: false,
    activatingProjects: {},
    servers: {
      'srv-1': {
        serverId: 'srv-1',
        serverTitle: 'Server 1',
        serverUrl: 'https://api.example',
        couchDbUrl: 'https://couch.example',
        shortCodePrefix: 'S1',
        description: '',
        activated,
        available: {},
      },
    },
  };
}

describe('rebuildDbs and deferred browser replication', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    syncStateService.clear();

    createLocalPouchDatabase.mockImplementation(({id}: {id: string}) => ({
      id,
      db: {name: id},
    }));
    createRemotePouchDbFromConnectionInfo.mockImplementation(
      ({couchUrl, databaseName}: {couchUrl: string; databaseName: string}) => {
        const id = `${couchUrl}/${databaseName}`;
        return {id, db: {name: id}};
      }
    );
    createPouchDbReplication.mockReturnValue({cancel: vi.fn()});
    couchInitialiser.mockResolvedValue(undefined);
    registerLocalDatabase.mockResolvedValue(undefined);
    registerRemoteDatabase.mockResolvedValue(undefined);
    registerSync.mockResolvedValue(undefined);
    closeAndRemoveSync.mockResolvedValue(undefined);
    closeAndRemoveRemoteDatabase.mockResolvedValue(undefined);
  });

  it('opens local and remote DBs without starting live replication when jwtToken is absent', async () => {
    const state = makeProjectsState({
      'proj-1': makeActivatedProject({projectId: 'proj-1'}),
    });

    await rebuildDbs(state);

    expect(createLocalPouchDatabase).toHaveBeenCalledWith({
      id: 'srv-1_proj-1_data',
    });
    expect(couchInitialiser).toHaveBeenCalledTimes(1);
    expect(registerLocalDatabase).toHaveBeenCalledWith(
      'srv-1_proj-1_data',
      expect.anything(),
      {tolerant: true}
    );
    expect(registerRemoteDatabase).toHaveBeenCalledWith(
      'https://couch.example/data-proj-1',
      expect.anything(),
      {tolerant: true}
    );
    expect(createPouchDbReplication).not.toHaveBeenCalled();
    expect(registerSync).not.toHaveBeenCalled();
  });

  it('starts live replication immediately when jwtToken is already persisted (native build)', async () => {
    const state = makeProjectsState({
      'proj-1': makeActivatedProject({
        projectId: 'proj-1',
        jwtToken: 'persisted-jwt',
      }),
    });

    await rebuildDbs(state);

    expect(registerLocalDatabase).toHaveBeenCalledTimes(1);
    expect(registerRemoteDatabase).toHaveBeenCalledTimes(1);
    expect(createPouchDbReplication).toHaveBeenCalledTimes(1);
    expect(registerSync).toHaveBeenCalledTimes(1);
  });

  it('isolates per-project failures so other local DBs still open offline', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    couchInitialiser
      .mockRejectedValueOnce(new Error('corrupt local db'))
      .mockResolvedValueOnce(undefined);

    const state = makeProjectsState({
      'proj-bad': makeActivatedProject({projectId: 'proj-bad'}),
      'proj-good': makeActivatedProject({projectId: 'proj-good'}),
    });

    await expect(rebuildDbs(state)).resolves.toBeUndefined();

    expect(registerLocalDatabase).toHaveBeenCalledTimes(1);
    expect(registerLocalDatabase).toHaveBeenCalledWith(
      'srv-1_proj-good_data',
      expect.anything(),
      {tolerant: true}
    );
    errorSpy.mockRestore();
  });

  it('keeps local DB open if remote DB setup throws', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    createRemotePouchDbFromConnectionInfo.mockImplementationOnce(() => {
      throw new Error('bad remote url');
    });

    const state = makeProjectsState({
      'proj-1': makeActivatedProject({
        projectId: 'proj-1',
        jwtToken: 'persisted-jwt',
      }),
    });

    await expect(rebuildDbs(state)).resolves.toBeUndefined();

    expect(registerLocalDatabase).toHaveBeenCalledTimes(1);
    expect(registerSync).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('marks unauthenticated replicating projects as error in syncStateService without touching authenticated or local-only ones', () => {
    const state = makeProjectsState({
      'proj-unauthed': makeActivatedProject({
        projectId: 'proj-unauthed',
        syncMode: 'both',
      }),
      'proj-authed': makeActivatedProject({
        projectId: 'proj-authed',
        syncMode: 'both',
        jwtToken: 'fresh-jwt',
      }),
      'proj-local-only': makeActivatedProject({
        projectId: 'proj-local-only',
        syncMode: 'none',
        syncId: undefined,
      }),
    });

    markUnauthenticatedReplications(state);

    expect(
      syncStateService.getSyncState('srv-1', 'proj-unauthed')?.status
    ).toBe('error');
    expect(
      syncStateService.getSyncState('srv-1', 'proj-authed')
    ).toBeUndefined();
    expect(
      syncStateService.getSyncState('srv-1', 'proj-local-only')
    ).toBeUndefined();
  });

  it('arms live replication in updateDatabaseCredentials once a token arrives', async () => {
    const localDb = {id: 'srv-1_proj-1_data', db: {name: 'srv-1_proj-1_data'}};
    getLocalDatabase.mockReturnValue(localDb);

    const store = configureStore({
      reducer: {projects: projectReducer},
      preloadedState: {
        projects: makeProjectsState({
          'proj-1': makeActivatedProject({
            projectId: 'proj-1',
            syncMode: 'both',
            syncId: undefined,
          }),
        }),
      },
    });

    await store.dispatch(
      updateDatabaseCredentials({serverId: 'srv-1', token: 'fresh-jwt'})
    );

    expect(createPouchDbReplication).toHaveBeenCalledTimes(1);
    expect(registerSync).toHaveBeenCalledTimes(1);
    const updated =
      store.getState().projects.servers['srv-1'].activated['proj-1'];
    expect(updated.database.remote.connectionConfiguration.jwtToken).toBe(
      'fresh-jwt'
    );
    expect(updated.database.remote.syncId).toBe(
      'srv-1_proj-1_data-https://couch.example/data-proj-1'
    );
  });

  it('updates syncMode and attachment preference without starting unauthenticated replication when jwtToken is absent', async () => {
    const localDb = {id: 'srv-1_proj-1_data', db: {name: 'srv-1_proj-1_data'}};
    const remoteDb = {name: 'https://couch.example/data-proj-1'};
    getLocalDatabase.mockReturnValue(localDb);
    getRemoteDatabase.mockReturnValue(remoteDb);

    const store = configureStore({
      reducer: {projects: projectReducer},
      preloadedState: {
        projects: makeProjectsState({
          'proj-1': makeActivatedProject({
            projectId: 'proj-1',
            syncMode: 'none',
            syncId: undefined,
            isSyncingAttachments: true,
          }),
        }),
      },
    });

    await store.dispatch(
      setSyncMode({
        serverId: 'srv-1',
        projectId: 'proj-1',
        syncMode: 'both',
      })
    );
    expect(createPouchDbReplication).not.toHaveBeenCalled();
    expect(
      store.getState().projects.servers['srv-1'].activated['proj-1'].database
        .syncMode
    ).toBe('both');
    expect(syncStateService.getSyncState('srv-1', 'proj-1')?.status).toBe(
      'error'
    );

    store.dispatch(
      stopSyncingAttachments({serverId: 'srv-1', projectId: 'proj-1'})
    );
    store.dispatch(
      startSyncingAttachments({serverId: 'srv-1', projectId: 'proj-1'})
    );
    expect(createPouchDbReplication).not.toHaveBeenCalled();
    expect(
      store.getState().projects.servers['srv-1'].activated['proj-1'].database
        .isSyncingAttachments
    ).toBe(true);
  });
});
