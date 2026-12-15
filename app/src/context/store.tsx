// SPDX-License-Identifier: Apache-2.0
import {logError, logInfo, logWarn} from '@faims3/forms';
import {configureStore} from '@reduxjs/toolkit';
import React, {useEffect, useRef} from 'react';
import {
  Provider,
  TypedUseSelectorHook,
  useDispatch,
  useSelector,
} from 'react-redux';
import {
  createMigrate,
  FLUSH,
  PAUSE,
  PERSIST,
  persistReducer,
  persistStore,
  PURGE,
  REGISTER,
  REHYDRATE,
  type PersistedState,
} from 'redux-persist';
import {PersistGate} from 'redux-persist/integration/react';
import {config} from '../buildconfig';
import LoadingApp from '../gui/components/loadingApp';
import {logError as logAppError} from '../logging';
import {initialise} from '../sync/initialize';
import alertsReducer, {addAlert} from './slices/alertSlice';
import contextualLayersReducer, {
  bindContextualLayersStore,
} from './slices/contextualLayersSlice';
import authReducer, {
  refreshAllUsers,
  refreshIsAuthenticated,
  refreshToken,
  selectIsAuthenticated,
} from './slices/authSlice';
import {databaseService} from './slices/helpers/databaseService';
import {
  bindDbTokenStore,
  dbTokenService,
} from './slices/helpers/dbTokenService';
import projectsReducer, {
  initialiseProjects,
  updateProjectEffectiveRoles,
} from './slices/projectSlice';
import {PROJECTS_PERSIST_BLACKLIST} from './projectsPersistConfig';
import {
  migrateProjectsActivationSplitV3,
  migrateProjectsDropJwtTokenV5,
  migrateProjectsPersistedState,
  migrateProjectsQuickShareQrV4,
  migrateProjectsSyncModeV2,
} from './slices/projectsPersistMigration';
import {requestDbTokens} from '../utils/apiOperations/auth';

// The below configures indexed DB storage which has a greater limit than
// localStorage. UI specs contain images.

// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore
import storage from 'redux-persist-indexeddb-storage';

// Configure persistence for the auth slice
const authPersistConfig = {key: 'auth', storage: storage('faims-auth-db')};
const persistedAuthReducer = persistReducer(authPersistConfig, authReducer);

const PERSIST_MIGRATION_LOG = '[redux-persist-migration]';

// Configure persistence for the projects slice
const projectsPersistConfig = {
  key: 'projects',
  version: 5,
  storage: storage('faims-projects-db'),
  blacklist: [...PROJECTS_PERSIST_BLACKLIST],
  migrate: createMigrate(
    {
      0: (state: PersistedState) => state,
      1: (state: PersistedState) => {
        const fromVersion = state?._persist?.version ?? 'unknown';
        logInfo(`${PERSIST_MIGRATION_LOG} version_migrate`, {
          fromVersion,
          toVersion: 1,
          slice: 'projects',
        });
        if (!state) {
          logWarn(`${PERSIST_MIGRATION_LOG} version_migrate_skipped`, {
            toVersion: 1,
            slice: 'projects',
            reason: 'empty_state',
          });
          return state;
        }
        try {
          const migrated = migrateProjectsPersistedState(state);
          return {...migrated, _persist: state._persist};
        } catch (err) {
          logWarn(`${PERSIST_MIGRATION_LOG} version_migrate_failed`, {
            fromVersion,
            toVersion: 1,
            slice: 'projects',
            message: err instanceof Error ? err.message : String(err),
          });
          logError(
            new Error('redux-persist projects migration failed unexpectedly'),
            {
              fromVersion,
              toVersion: 1,
              slice: 'projects',
              cause: err instanceof Error ? err.message : String(err),
            }
          );
          throw err;
        }
      },
      2: (state: PersistedState) => {
        const fromVersion = state?._persist?.version ?? 'unknown';
        logInfo(`${PERSIST_MIGRATION_LOG} version_migrate`, {
          fromVersion,
          toVersion: 2,
          slice: 'projects',
        });
        if (!state) {
          return state;
        }
        try {
          const migrated = migrateProjectsSyncModeV2(state);
          return {...migrated, _persist: state._persist};
        } catch (err) {
          logWarn(`${PERSIST_MIGRATION_LOG} version_migrate_failed`, {
            fromVersion,
            toVersion: 2,
            slice: 'projects',
            message: err instanceof Error ? err.message : String(err),
          });
          throw err;
        }
      },
      3: async (state: PersistedState) => {
        const fromVersion = state?._persist?.version ?? 'unknown';
        logInfo(`${PERSIST_MIGRATION_LOG} version_migrate`, {
          fromVersion,
          toVersion: 3,
          slice: 'projects',
        });
        if (!state) {
          return state;
        }
        try {
          const migrated = await migrateProjectsActivationSplitV3(state);
          return {...migrated, _persist: state._persist};
        } catch (err) {
          logWarn(`${PERSIST_MIGRATION_LOG} version_migrate_failed`, {
            fromVersion,
            toVersion: 3,
            slice: 'projects',
            message: err instanceof Error ? err.message : String(err),
          });
          throw err;
        }
      },
      4: (state: PersistedState) => {
        const fromVersion = state?._persist?.version ?? 'unknown';
        logInfo(`${PERSIST_MIGRATION_LOG} version_migrate`, {
          fromVersion,
          toVersion: 4,
          slice: 'projects',
        });
        if (!state) {
          return state;
        }
        try {
          const migrated = migrateProjectsQuickShareQrV4(state);
          return {...migrated, _persist: state._persist};
        } catch (err) {
          logWarn(`${PERSIST_MIGRATION_LOG} version_migrate_failed`, {
            fromVersion,
            toVersion: 4,
            slice: 'projects',
            message: err instanceof Error ? err.message : String(err),
          });
          throw err;
        }
      },
      5: (state: PersistedState) => {
        const fromVersion = state?._persist?.version ?? 'unknown';
        logInfo(`${PERSIST_MIGRATION_LOG} version_migrate`, {
          fromVersion,
          toVersion: 5,
          slice: 'projects',
        });
        if (!state) {
          return state;
        }
        try {
          const migrated = migrateProjectsDropJwtTokenV5(state);
          return {...migrated, _persist: state._persist};
        } catch (err) {
          logWarn(`${PERSIST_MIGRATION_LOG} version_migrate_failed`, {
            fromVersion,
            toVersion: 5,
            slice: 'projects',
            message: err instanceof Error ? err.message : String(err),
          });
          throw err;
        }
      },
    } as unknown as Parameters<typeof createMigrate>[0],
    {debug: false}
  ),
};

const persistedProjectsReducer = persistReducer(
  projectsPersistConfig,
  projectsReducer
);

// Downloaded map-layer metadata and paint preferences. New on this branch;
// kept out of the deprecated Pouch local_state database.
const contextualLayersPersistConfig = {
  key: 'contextual-layers',
  storage: storage('faims-contextual-layers-db'),
};
const persistedContextualLayersReducer = persistReducer(
  contextualLayersPersistConfig,
  contextualLayersReducer
);

// Configure the store
export const store = configureStore({
  reducer: {
    // auth slice (persisted)
    auth: persistedAuthReducer,
    // projects slice (persisted)
    projects: persistedProjectsReducer,
    // map layer files, style, and seen-listing hashes (persisted)
    contextualLayers: persistedContextualLayersReducer,
    // not persisted - alerts
    alerts: alertsReducer,
  },
  middleware: getDefaultMiddleware =>
    getDefaultMiddleware({
      serializableCheck: {
        ignoredActions: [FLUSH, REHYDRATE, PAUSE, PERSIST, PURGE, REGISTER],
      },
    }),
});

// Setup persistor export for app persist gate
const persistor = persistStore(store);
bindContextualLayersStore(store);

// Throttle per-server directory lifecycle re-sync triggered by DB token denials.
const deniedResyncInFlight = new Set<string>();

bindDbTokenStore({
  getActiveUserForServer(serverId?: string) {
    const auth = store.getState().auth;
    if (
      auth.activeUser &&
      (!serverId || auth.activeUser.serverId === serverId)
    ) {
      return {
        serverId: auth.activeUser.serverId,
        username: auth.activeUser.username,
      };
    }
    if (serverId) {
      const users = auth.servers[serverId]?.users;
      const first = users ? Object.keys(users)[0] : undefined;
      if (first) {
        return {serverId, username: first};
      }
    }
    return undefined;
  },
  getActivatedProjectIds(serverId: string) {
    const server = store.getState().projects.servers[serverId];
    return server ? Object.keys(server.activated) : [];
  },
  fetchDbTokens(serverId: string, username: string, projectIds: string[]) {
    return requestDbTokens(serverId, username, {projectIds});
  },
  async refreshAppToken(serverId: string, username: string) {
    await store.dispatch(refreshToken({serverId, username}));
  },
  onEffectiveRolesUpdated(serverId, updates) {
    store.dispatch(updateProjectEffectiveRoles({serverId, updates}));
  },
  onProjectDenied({serverId, projectId, reason}) {
    console.warn(
      `DB token denied for project ${projectId} on server ${serverId}: ${reason}`
    );
    // Trigger lifecycle/tombstone probe via directory re-initialisation for
    // this server (debounced so concurrent denials do not stampede).
    if (!deniedResyncInFlight.has(serverId)) {
      deniedResyncInFlight.add(serverId);
      void store
        .dispatch(initialiseProjects({serverId}))
        .finally(() => deniedResyncInFlight.delete(serverId));
    }
  },
});

// Infer types from store
export type RootState = ReturnType<typeof store.getState>;
export type AppDispatch = typeof store.dispatch;

// Create typed hooks
export const useAppDispatch: () => AppDispatch = useDispatch;
export const useAppSelector: TypedUseSelectorHook<RootState> = useSelector;

const LoadingComponent = LoadingApp;

// Provider component
export const StateProvider: React.FC<{children: React.ReactNode}> = ({
  children,
}) => {
  return (
    <Provider store={store}>
      {
        // Persistence gate to ensure app is not loaded before auth slice persists
      }
      <PersistGate loading={<LoadingComponent />} persistor={persistor}>
        {children}
      </PersistGate>
    </Provider>
  );
};

/**
 * TokenRefreshTimer component
 * Handles periodic token refresh attempts and authentication status checks
 */
const TokenRefreshTimer: React.FC = () => {
  const dispatch = useAppDispatch();
  const isAuthenticated = useAppSelector(selectIsAuthenticated);

  useEffect(() => {
    const refreshTokenAndCheckAuth = async () => {
      try {
        // This dispatch handles the case where there is no active user or
        // similar concerns - avoids us needing to worry about reading state
        // synchronously here
        await dispatch(refreshAllUsers());
      } finally {
        // Always check authentication status after refresh attempt
        dispatch(refreshIsAuthenticated({}));
      }
    };

    // Initial check
    refreshTokenAndCheckAuth();

    // Set up interval
    const intervalId = setInterval(
      refreshTokenAndCheckAuth,
      config.tokenRefreshIntervalMs
    );

    // Cleanup
    return () => clearInterval(intervalId);
  }, [dispatch, isAuthenticated]);

  return null;
};

/**
 * NetworkUpHandler component
 *
 * Attaches to the network up condition a token
 * refresh so that a token refresh is always attempted when the network comes
 * back up.
 */
const NetworkUpHandler: React.FC = () => {
  const dispatch = useAppDispatch();
  const isAuthenticated = useAppSelector(selectIsAuthenticated);

  useEffect(() => {
    const promptRefresh = async () => {
      try {
        // This dispatch handles the case where there is no active user or
        // similar concerns - avoids us needing to worry about reading state
        // synchronously here
        await dispatch(refreshAllUsers());
      } finally {
        // Always check authentication status after refresh attempt
        dispatch(refreshIsAuthenticated({}));
      }
    };

    // Attach to network up handler
    window.addEventListener('online', promptRefresh);

    return () => {
      // Detach for cleanup
      window.removeEventListener('online', promptRefresh);
    };
  }, [dispatch, isAuthenticated]);

  return null;
};

/**
 * InitialiseGate component This checks that the app store is initialised,
 * returning loading fall back. Initiates if not, and only runs once.
 *
 * It also starts a timer process which refreshes the token.
 */
export const InitialiseGate: React.FC<{children: React.ReactNode}> = ({
  children,
}) => {
  const dispatch = useAppDispatch();
  const mounted = useRef(false);

  const projectStoreInitialised = useAppSelector(
    state => state.projects.isInitialised
  );

  useEffect(() => {
    // Don't initialise twice
    if (mounted.current) {
      return;
    }

    // mark as started
    mounted.current = true;

    const init = async () => {
      await initialise()
        .then(({offlineMapsDBReset}) => {
          if (offlineMapsDBReset) {
            dispatch(
              addAlert({
                message:
                  'An error occurred while upgrading your offline maps. You may need to re-download your offline map regions.',
                severity: 'warning',
              })
            );
          }
        })
        .catch(err => {
          console.error('Could not initialise: ', err);
          dispatch(
            addAlert({
              message:
                err instanceof Error ? err.message : 'Initialisation failed',
              severity: 'error',
            })
          );
        });
    };

    // Run initialisation logic
    init();
  }, []);

  if (!projectStoreInitialised) {
    return <LoadingComponent />;
  }

  return (
    <>
      {
        // Include timer
      }
      <TokenRefreshTimer />
      <NetworkUpHandler />
      {children}
    </>
  );
};

/**
 * Dangerous function which resets the redux store, purges persistence, and
 * clears all localStorage
 */
export const clearReduxAndLocalStorage = async () => {
  // Clear transient Mode 2 DB tokens
  dbTokenService.clearAll();
  // Reset the store
  store.dispatch({type: 'RESET_STORE'});
  // then ensure persistence is cleared out
  await persistor.purge();
  // then also clear all local storage
  localStorage.clear();
};

export const wipeAllDatabases = async () => {
  // cast and get state
  const state = store.getState() as RootState;
  for (const server of Object.values(state.projects.servers)) {
    for (const project of Object.values(server.activated)) {
      if (project.database) {
        // Local DB should be wiped
        const localDb = databaseService.getLocalDatabase(
          project.database.localDbId
        );
        // Destroy
        await localDb?.destroy();
        // Then remove
        localDb &&
          (await databaseService.closeAndRemoveLocalDatabase(
            project.database.localDbId
          ));
      }
    }
  }

  const dbsToWipe = [databaseService.getLocalStateDatabase()];
  for (const db of dbsToWipe) {
    try {
      console.debug(await db.destroy());
    } catch (err) {
      logAppError(err);
    }
  }
};
