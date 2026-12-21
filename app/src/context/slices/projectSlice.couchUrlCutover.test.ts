// SPDX-License-Identifier: Apache-2.0
import {ProjectStatus} from '@faims3/data-model';
import {configureStore} from '@reduxjs/toolkit';
import {beforeEach, describe, expect, it, vi} from 'vitest';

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
  reconcileRemoteCouchUrlAfterListing,
  updateProjectDetails,
  type ActivatedProject,
  type ProjectsState,
} from './projectSlice';

const SERVER_ID = 'server-a';
const PROJECT_ID = 'proj-1';
const OLD_COUCH_URL = 'http://couch.example:5984';
const NEW_PROXY_URL = 'http://proxy.example:5985';
const DB_NAME = `data-${PROJECT_ID}`;

function makeActivatedProject(
  overrides: {
    couchUrl?: string;
    remoteDbId?: string;
    syncId?: string;
    syncMode?: 'none' | 'push' | 'pull' | 'both';
  } = {}
): ActivatedProject {
  const couchUrl = overrides.couchUrl ?? OLD_COUCH_URL;
  const remoteDbId = overrides.remoteDbId ?? `${couchUrl}/${DB_NAME}`;
  return {
    projectId: PROJECT_ID,
    serverId: SERVER_ID,
    name: 'Test Project',
    description: 'desc',
    status: ProjectStatus.OPEN,
    uiSpecificationId: 'ui-1',
    isActivated: true,
    database: {
      localDbId: `local-${PROJECT_ID}`,
      syncMode: overrides.syncMode ?? 'both',
      isSyncingAttachments: false,
      remote: {
        remoteDbId,
        syncId:
          overrides.syncMode === 'none'
            ? undefined
            : (overrides.syncId ?? `local-${PROJECT_ID}->${remoteDbId}`),
        connectionConfiguration: {
          jwtToken: 'jwt-123',
          couchUrl,
          databaseName: DB_NAME,
        },
      },
    },
  };
}

function makeProjectsState({
  serverCouchDbUrl,
  project,
}: {
  serverCouchDbUrl: string;
  project: ActivatedProject;
}): ProjectsState {
  return {
    ...initialProjectState,
    servers: {
      [SERVER_ID]: {
        serverId: SERVER_ID,
        serverUrl: 'https://conductor.example',
        couchDbUrl: serverCouchDbUrl,
        listed: {},
        activated: {[PROJECT_ID]: project},
      },
    },
  };
}

describe('projectSlice Couch-to-proxy URL cutover', () => {
  const fakeLocalDb = {name: `local-${PROJECT_ID}`};
  const fakeRemoteDb = {name: 'remote-pouch'};
  const fakeReplication = {cancel: vi.fn()};

  beforeEach(() => {
    vi.clearAllMocks();
    dbHelpersMocks.createLocalPouchDatabase.mockReturnValue(fakeLocalDb);
    dbHelpersMocks.createRemotePouchDbFromConnectionInfo.mockImplementation(
      (cfg: {couchUrl: string; databaseName: string}) => ({
        db: fakeRemoteDb,
        id: `${cfg.couchUrl.replace(/\/$/, '')}/${cfg.databaseName}`,
      })
    );
    dbHelpersMocks.createPouchDbReplication.mockReturnValue(fakeReplication);
    dbServiceMocks.getLocalDatabase.mockReturnValue(fakeLocalDb);
  });

  it('updateProjectDetails updates server.couchDbUrl and activated remote connectionConfiguration.couchUrl', () => {
    const initial = makeProjectsState({
      serverCouchDbUrl: OLD_COUCH_URL,
      project: makeActivatedProject({couchUrl: OLD_COUCH_URL}),
    });

    const next = projectsReducer(
      initial,
      updateProjectDetails({
        serverId: SERVER_ID,
        projectId: PROJECT_ID,
        name: 'Test Project',
        description: 'desc',
        status: ProjectStatus.OPEN,
        couchDbUrl: NEW_PROXY_URL,
      })
    );

    expect(next.servers[SERVER_ID].couchDbUrl).toBe(NEW_PROXY_URL);
    expect(
      next.servers[SERVER_ID].activated[PROJECT_ID].database?.remote
        ?.connectionConfiguration.couchUrl
    ).toBe(NEW_PROXY_URL);
    // remoteDbId keeps the old handle id until reconcileRemoteCouchUrlAfterListing rebinds it
    expect(
      next.servers[SERVER_ID].activated[PROJECT_ID].database?.remote?.remoteDbId
    ).toBe(`${OLD_COUCH_URL}/${DB_NAME}`);
  });

  it('rebuildDbs prefers server.couchDbUrl over stale persisted remote connectionConfiguration.couchUrl', async () => {
    const staleProject = makeActivatedProject({
      couchUrl: OLD_COUCH_URL,
      remoteDbId: `${OLD_COUCH_URL}/${DB_NAME}`,
    });
    const state = makeProjectsState({
      serverCouchDbUrl: NEW_PROXY_URL,
      project: staleProject,
    });

    await rebuildDbs(state);

    expect(
      dbHelpersMocks.createRemotePouchDbFromConnectionInfo
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        couchUrl: NEW_PROXY_URL,
        databaseName: DB_NAME,
        jwtToken: 'jwt-123',
      })
    );
    // Registered under persisted remoteDbId so reconcileRemoteCouchUrlAfterListing can swap it cleanly
    expect(dbServiceMocks.registerRemoteDatabase).toHaveBeenCalledWith(
      `${OLD_COUCH_URL}/${DB_NAME}`,
      fakeRemoteDb,
      {tolerant: true}
    );
  });

  it('rebuildDbs falls back to persisted remote couchUrl when server.couchDbUrl is empty', async () => {
    const state = makeProjectsState({
      serverCouchDbUrl: '',
      project: makeActivatedProject({couchUrl: OLD_COUCH_URL}),
    });

    await rebuildDbs(state);

    expect(
      dbHelpersMocks.createRemotePouchDbFromConnectionInfo
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        couchUrl: OLD_COUCH_URL,
        databaseName: DB_NAME,
      })
    );
  });

  it('reconcileRemoteCouchUrlAfterListing no-ops when remoteDbId already matches server.couchDbUrl', async () => {
    const store = configureStore({
      reducer: {projects: projectsReducer},
      preloadedState: {
        projects: makeProjectsState({
          serverCouchDbUrl: NEW_PROXY_URL,
          project: makeActivatedProject({
            couchUrl: NEW_PROXY_URL,
            remoteDbId: `${NEW_PROXY_URL}/${DB_NAME}`,
          }),
        }),
      },
    });

    await store.dispatch(reconcileRemoteCouchUrlAfterListing());

    expect(dbServiceMocks.closeAndRemoveSync).not.toHaveBeenCalled();
    expect(dbServiceMocks.closeAndRemoveRemoteDatabase).not.toHaveBeenCalled();
    expect(
      dbHelpersMocks.createRemotePouchDbFromConnectionInfo
    ).not.toHaveBeenCalled();
  });

  it('reconcileRemoteCouchUrlAfterListing tears down stale handles, recreates remote + sync, and updates Redux', async () => {
    const oldRemoteId = `${OLD_COUCH_URL}/${DB_NAME}`;
    const oldSyncId = `local-${PROJECT_ID}->${oldRemoteId}`;
    const store = configureStore({
      reducer: {projects: projectsReducer},
      preloadedState: {
        projects: makeProjectsState({
          serverCouchDbUrl: NEW_PROXY_URL,
          project: makeActivatedProject({
            couchUrl: NEW_PROXY_URL,
            remoteDbId: oldRemoteId,
            syncId: oldSyncId,
            syncMode: 'both',
          }),
        }),
      },
    });

    await store.dispatch(reconcileRemoteCouchUrlAfterListing());

    const expectedNewRemoteId = `${NEW_PROXY_URL}/${DB_NAME}`;
    const expectedNewSyncId = `local-${PROJECT_ID}->${expectedNewRemoteId}`;
    expect(dbServiceMocks.closeAndRemoveSync).toHaveBeenCalledWith(oldSyncId);
    expect(dbServiceMocks.closeAndRemoveRemoteDatabase).toHaveBeenCalledWith(
      oldRemoteId
    );
    expect(dbServiceMocks.registerRemoteDatabase).toHaveBeenCalledWith(
      expectedNewRemoteId,
      fakeRemoteDb,
      {tolerant: true}
    );
    expect(dbServiceMocks.registerSync).toHaveBeenCalledWith(
      expectedNewSyncId,
      fakeReplication,
      {tolerant: true}
    );

    const updatedRemote =
      store.getState().projects.servers[SERVER_ID].activated[PROJECT_ID]
        .database?.remote;
    expect(updatedRemote?.remoteDbId).toBe(expectedNewRemoteId);
    expect(updatedRemote?.syncId).toBe(expectedNewSyncId);
    expect(updatedRemote?.connectionConfiguration.couchUrl).toBe(NEW_PROXY_URL);
  });

  it('reconcileRemoteCouchUrlAfterListing rebinds remote without starting replication when syncMode is none', async () => {
    const oldRemoteId = `${OLD_COUCH_URL}/${DB_NAME}`;
    const store = configureStore({
      reducer: {projects: projectsReducer},
      preloadedState: {
        projects: makeProjectsState({
          serverCouchDbUrl: NEW_PROXY_URL,
          project: makeActivatedProject({
            couchUrl: OLD_COUCH_URL,
            remoteDbId: oldRemoteId,
            syncMode: 'none',
          }),
        }),
      },
    });

    await store.dispatch(reconcileRemoteCouchUrlAfterListing());

    expect(dbServiceMocks.closeAndRemoveSync).not.toHaveBeenCalled();
    expect(dbServiceMocks.closeAndRemoveRemoteDatabase).toHaveBeenCalledWith(
      oldRemoteId
    );
    expect(dbServiceMocks.registerRemoteDatabase).toHaveBeenCalledWith(
      `${NEW_PROXY_URL}/${DB_NAME}`,
      fakeRemoteDb,
      {tolerant: true}
    );
    expect(dbServiceMocks.registerSync).not.toHaveBeenCalled();
    const updatedRemote =
      store.getState().projects.servers[SERVER_ID].activated[PROJECT_ID]
        .database?.remote;
    expect(updatedRemote?.remoteDbId).toBe(`${NEW_PROXY_URL}/${DB_NAME}`);
    expect(updatedRemote?.syncId).toBeUndefined();
  });
});
