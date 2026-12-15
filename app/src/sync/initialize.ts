// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: index.ts
 * Description:
 *   TODO
 */

import {initialiseMaps} from '@faims3/forms';
import PouchDB from 'pouchdb-browser';
import pouchdbDebug from 'pouchdb-debug';
import {config} from '../buildconfig';
import {bootstrapWebSessions} from '../context/slices/authSlice';
import {
  compileSpecs,
  initialiseAllProjects,
  initialiseServers,
  markInitialised,
  markUnauthenticatedReplications,
  reassessSchemaCompatibility,
  rebuildDbs,
} from '../context/slices/projectSlice';
import {store} from '../context/store';
import {logError} from '../logging';
PouchDB.plugin(pouchdbDebug);

/**
 * If we are installed on a device that was previously running
 * v1.0 of the app, the database structure has changed
 * such that no existing data will be recognised.
 *
 * Here we try to make the smallest change possible to
 * allow the data to be seen which is to rename databases
 * to use the new naming convention.   The user will
 * need to re-activate the notebooks but should then see
 * their data.
 */
const migrateOldDatabases = async () => {
  if (indexedDB.databases === undefined) {
    console.warn(
      'IndexedDB databases API not supported, cannot migrate old databases'
    );
    return;
  }
  const getDataDbsPrimitive = async () => {
    const PREFIX = '_pouch_data_';
    const dbList = await indexedDB.databases();
    const dbs = dbList.filter(
      db => db.name && db.name.startsWith(PREFIX) && db.name.includes('||')
    );
    return dbs.map(db => {
      const name = db.name!;
      // get the pouchdb database name from the IDB name
      const dbName = name.replace(PREFIX, '');
      const [projectId, serverId] = dbName.split('||');
      return {
        projectId,
        serverId,
        dbName: 'data_' + dbName, // name of old PouchDB database
      };
    });
  };

  const dbNames = await getDataDbsPrimitive();

  // Migrate each of the old databases and then delete it
  for (const {serverId, projectId, dbName: oldDbName} of dbNames) {
    // If it matches, we need to rename it
    const newDbName = `${serverId}_${projectId}_data`;
    const oldDb = new PouchDB(oldDbName);
    const newDb = new PouchDB(newDbName);
    console.log(`Migrating old database ${oldDbName} to new name ${newDbName}`);
    try {
      await PouchDB.replicate(oldDb, newDb, {
        live: false,
      });
      console.log(
        `Migrated old database ${oldDbName} to new name ${newDbName}`
      );
      console.log('Deleting old database:', oldDbName);
      indexedDB.deleteDatabase('_pouch_' + oldDbName);
    } catch (err) {
      console.error(err);
      logError(`Error migrating old database ${oldDbName}`);
    }
  }
};

// Initialise the offline-map database without blocking app startup.
// Returns true if the database was reset after a failed migration.
async function initialiseOfflineMaps(): Promise<boolean> {
  try {
    const {databaseReset} = await initialiseMaps();
    return databaseReset;
  } catch (error) {
    // Log the error and allow the rest of the app to continue initialising.
    console.error('Could not initialise offline maps:', error);
    logError('Could not initialise offline maps');
    return false;
  }
}

/**
 *
 * @returns creates all project PouchDB objects and metadata
 * DBs synced
 */
export async function initialise() {
  if (config.debugPouchdb) PouchDB.debug.enable('*');
  else PouchDB.debug.disable();

  // first migrate old databases if configured to do so
  if (config.migrateOldDatabases) await migrateOldDatabases();

  // Initialise the offline-map IndexedDB and record whether it was reset.
  const offlineMapsDBReset = await initialiseOfflineMaps();

  // Get current state/dispatch const state = store.getState();

  // Rebuild all of the databases. Local PouchDB instances always open offline;
  // live remote replications start here only when credentials are already
  // persisted (native builds). On browser builds jwtToken is stripped on
  // persist, so live replication stays unarmed until bootstrapWebSessions() or
  // a later reconnect/sign-in supplies a token via updateDatabaseCredentials().
  await rebuildDbs(store.getState().projects);

  // Persisted compatibility tiers were written by whichever app version last
  // fetched each notebook; re-evaluate them against this build (offline-safe,
  // no network) before anything renders or compiles.
  store.dispatch(reassessSchemaCompatibility());

  // Compile all ui specs (synchronously)
  compileSpecs(store.getState().projects);

  // Browser builds hold no persisted tokens. Restore them from the refresh
  // cookies now that local DBs exist for updateDatabaseCredentials to re-arm,
  // and before the server and project fetches below need them. Failure leaves
  // the connection signed out; local data stays usable.
  try {
    await store.dispatch(bootstrapWebSessions());
  } catch (error) {
    console.error('Failed to bootstrap web sessions:', error);
    logError('Failed to bootstrap web sessions');
  }

  // Any replicating project still lacking a token after bootstrap (offline
  // boot or expired refresh cookie) did not start live replication; reflect
  // that in syncStateService so the UI does not report sync as complete and
  // pull-catch-up checks do not hang offline.
  markUnauthenticatedReplications(store.getState().projects);

  // This initialises and potentially updates the servers by fetching their data
  // from corresponding API
  await store.dispatch(initialiseServers());

  // Then we want to initialise all the projects too
  await store.dispatch(initialiseAllProjects());

  // Once this is done - mark initialisation complete
  store.dispatch(markInitialised());

  // TODO bring this back?
  // register_basic_automerge_resolver(events);

  return {
    offlineMapsDBReset,
  };
}
