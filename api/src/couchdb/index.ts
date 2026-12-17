// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: index.ts
 * Description:
 *    Core functions to access the various databases used by the application
 */

import PouchDB from 'pouchdb';
import PouchDBFind from 'pouchdb-find';
PouchDB.plugin(PouchDBFind);
PouchDB.plugin(require('pouchdb-security-helper'));

import {
  AuthDatabase,
  applyVersionedInitialisation,
  DATABASE_TYPE,
  DatabaseInterface,
  DatabaseType,
  hashProxyAclState,
  initAuthDB,
  initDataDB,
  initInvitesDB,
  initMigrationsDB,
  initPeopleDB,
  initProjectsDB,
  initMapAssetsDB,
  initTeamsDB,
  initTemplatesDB,
  initTombstoneDB,
  InvitesDB,
  isProxyAclUpToDate,
  GetDbById,
  collectProjectDataDbs,
  dataDbNameForProject,
  mapWithConcurrencyLimit,
  migrateDbs,
  ProjectDataDbRef,
  recordProxyAclState,
  registerDbAtCurrentVersion,
  unregisterDbMigrationDoc,
  unregisterDbSetupDoc,
  MigrationsDB,
  PeopleDB,
  PeopleDBFields,
  PossibleConnectionInfo,
  ProjectDataObject,
  ProjectDocument,
  ProjectID,
  MapAssetsDB,
  TeamsDB,
  TemplateDB,
  TombstoneDB,
  type DbSetupDiagnostics,
  type DbSetupEvent,
  type DbSetupType,
  type InitialisationContent,
} from '@faims3/data-model';
import Nano from 'nano';
import {initialiseJWTKey} from '../auth/keySigning/initJWTKeys';
import {config} from '../buildconfig';
import * as Exceptions from '../exceptions';
import {
  createProxyAclReconciler,
  ensureProjectDataDbAcl,
} from './couchAuthProxyAcl';
import {createDbSetupRunLogger, handleDbSetupEvent} from './dbSetupLog';
import {getAllProjectsListing} from './notebooks';
import type {StartupMigrationLockStore} from './startupMigrationLock';
import {registerAdminUser} from './users';

const PROJECTS_DB_NAME = 'projects';
const TEMPLATES_DB_NAME = 'templates';
const AUTH_DB_NAME = 'auth';
const PEOPLE_DB_NAME = 'people';
const MIGRATIONS_DB_NAME = 'migrations';
const INVITE_DB_NAME = 'invites';
const TEAMS_DB_NAME = 'teams';
const MAP_ASSETS_DB_NAME = 'mapassets';
const TOMBSTONE_DB_NAME = 'tombstone';

let _projectsDB: DatabaseInterface<ProjectDocument> | undefined;
let _templatesDb: TemplateDB | undefined;
let _authDB: AuthDatabase | undefined;
let _usersDB: PeopleDB | undefined;
let _invitesDB: InvitesDB | undefined;
let _teamsDB: TeamsDB | undefined;
let _mapAssetsDB: MapAssetsDB | undefined;
let _tombstoneDB: TombstoneDB | undefined;
let _migrationsDB: MigrationsDB | undefined;

const pouchOptions = () => {
  const options: PouchDB.Configuration.RemoteDatabaseConfiguration = {};

  if (process.env.NODE_ENV === 'test') {
    options.adapter = 'memory';
  }

  if (config.localCouchdbAuth !== undefined) {
    options.auth = config.localCouchdbAuth;
  }
  return options;
};

export type CouchDBConnectionResult = {
  valid: boolean;
  /**
   * HEAD to Couch succeeded. GET `/` uses this instead of interpolating
   * {@link server_msg}, which may include the internal Couch URL.
   */
  canReachServer: boolean;
  /** Required DB names that returned not_found. */
  missingDatabases: string[];
  /** Required DB names whose info() call threw. */
  unreachableDatabases: string[];
  /** Operator diagnostic; may include the internal Couch URL. */
  server_msg?: string;
  database_errors?: string[];
  validate_error?: string;
};

export const databaseValidityReport: CouchDBConnectionResult = {
  valid: true,
  canReachServer: true,
  missingDatabases: [],
  unreachableDatabases: [],
  server_msg: '',
  database_errors: [],
  validate_error: '',
};

export const verifyCouchDBConnection = async () => {
  const result = databaseValidityReport;
  result.valid = true;
  result.canReachServer = true;
  result.missingDatabases = [];
  result.unreachableDatabases = [];
  result.server_msg = '';
  result.database_errors = [];
  result.validate_error = '';
  const url = config.couchdbInternalUrl;

  // can we reach the couchdb server?
  const response = await fetch(url, {
    method: 'HEAD',
    headers: {
      'Content-Type': 'application/json',
    },
  }).catch((error: unknown) => {
    result.server_msg = error instanceof Error ? error.message : String(error);
    return null;
  });

  if (!response) {
    result.valid = false;
    result.canReachServer = false;
    result.server_msg =
      `Unable to connect to CouchDB server at ${url}` +
      (result.server_msg ? ` (${result.server_msg})` : '');
    return result;
  }

  // now we know we can connect to the server, but can we connect to the database?
  const pouch_options = pouchOptions();
  // don't create databases if they don't exist
  pouch_options.skip_setup = true;

  // check for all required databases
  const required = ['people', 'projects', 'templates', 'auth'];

  for (let i = 0; i < required.length; i++) {
    const db = required[i];
    const dbName = config.couchdbInternalUrl + '/' + db;
    try {
      const dbInstance = new PouchDB(dbName, pouch_options);
      const info = (await dbInstance.info()) as any; // type does not include error
      if (info.error === 'not_found') {
        result.valid = false;
        result.missingDatabases.push(db);
        result.database_errors?.push(`Database ${db} not found`);
      }
    } catch (error: unknown) {
      result.valid = false;
      result.unreachableDatabases.push(db);
      const detail = error instanceof Error ? error.message : String(error);
      result.database_errors?.push(
        `Unable to connect to CouchDB database ${db}: ${detail}`
      );
    }
  }

  return result;
};

/** Resolve after `ms` milliseconds. */
const sleep = (ms: number) =>
  new Promise<void>(resolve => {
    setTimeout(resolve, ms);
  });

/**
 * Retry {@link verifyCouchDBConnection} until Couch accepts traffic and the
 * required databases exist. Compose `depends_on` only waits for the container
 * to start, so workers can race Couch's HTTP listener.
 */
export const waitForCouchDBConnection = async (
  attempts = 15,
  delayMs = 2000
): Promise<CouchDBConnectionResult> => {
  let last = await verifyCouchDBConnection();
  for (let attempt = 1; attempt < attempts && !last.valid; attempt++) {
    const detail =
      last.validate_error ||
      last.server_msg ||
      last.database_errors?.join('; ') ||
      'unknown error';
    console.warn(
      `CouchDB not ready (attempt ${attempt}/${attempts}): ${detail}`
    );
    await sleep(delayMs);
    last = await verifyCouchDBConnection();
  }
  return last;
};

export const getAuthDB = (): AuthDatabase => {
  if (!_authDB) {
    const pouch_options = pouchOptions();
    const dbName = config.couchdbInternalUrl + '/' + AUTH_DB_NAME;
    try {
      _authDB = new PouchDB(dbName, pouch_options);
    } catch (error) {
      throw new Exceptions.InternalSystemError(
        'Error occurred while getting auth database.'
      );
    }
  }
  return _authDB;
};

export const getUsersDB = (): PeopleDB => {
  if (!_usersDB) {
    const pouch_options = pouchOptions();
    const dbName = config.couchdbInternalUrl + '/' + PEOPLE_DB_NAME;
    try {
      _usersDB = new PouchDB<PeopleDBFields>(dbName, pouch_options);
    } catch {
      throw new Exceptions.InternalSystemError(
        'Error occurred while getting users database.'
      );
    }
  }

  return _usersDB;
};

export const localGetProjectsDb = (): DatabaseInterface<ProjectDocument> => {
  if (!_projectsDB) {
    const pouch_options = pouchOptions();
    const dbName = config.couchdbInternalUrl + '/' + PROJECTS_DB_NAME;
    try {
      _projectsDB = new PouchDB(dbName, pouch_options);
    } catch (error) {
      throw new Exceptions.InternalSystemError(
        'Error occurred while getting projects database.'
      );
    }
  }
  return _projectsDB;
};

export const getTemplatesDb = (): TemplateDB => {
  if (!_templatesDb) {
    const pouch_options = pouchOptions();
    const dbName = config.couchdbInternalUrl + '/' + TEMPLATES_DB_NAME;
    try {
      _templatesDb = new PouchDB(dbName, pouch_options);
    } catch (error) {
      throw new Exceptions.InternalSystemError(
        'Error occurred while getting templates database.'
      );
    }
  }
  return _templatesDb;
};

export const getMigrationDb = (): MigrationsDB => {
  if (!_migrationsDB) {
    const pouch_options = pouchOptions();
    const dbName = config.couchdbInternalUrl + '/' + MIGRATIONS_DB_NAME;
    try {
      _migrationsDB = new PouchDB(dbName, pouch_options);
    } catch (error) {
      throw new Exceptions.InternalSystemError(
        'Error occurred while getting migrations database.'
      );
    }
  }
  return _migrationsDB;
};

/**
 * The migrations DB holds the startup lock, the notebook schema marker and
 * db-setup records as well as version records, while {@link MigrationsDB}
 * types it as version records only. Structurally satisfies every store type
 * that reads or writes those other kinds.
 */
export type MigrationsDbStore = StartupMigrationLockStore & {
  get: (id: string) => Promise<unknown>;
  put: (doc: unknown) => Promise<unknown>;
  post: (doc: unknown) => Promise<{id: string}>;
  remove: (doc: {_id: string; _rev: string}) => Promise<unknown>;
  allDocs: (opts: {include_docs: boolean}) => Promise<{
    rows: Array<{id: string; doc?: unknown}>;
  }>;
};

/** {@link getMigrationDb} typed for every document kind it holds. */
export const getMigrationDbStore = (): MigrationsDbStore =>
  getMigrationDb() as unknown as MigrationsDbStore;

export const getInvitesDB = (): DatabaseInterface => {
  if (!_invitesDB) {
    const pouch_options = pouchOptions();
    const dbName = config.couchdbInternalUrl + '/' + INVITE_DB_NAME;
    try {
      _invitesDB = new PouchDB(dbName, pouch_options);
    } catch (error) {
      throw new Exceptions.InternalSystemError(
        'Error occurred while getting invites database.'
      );
    }
  }
  return _invitesDB;
};

export const getTeamsDB = (): TeamsDB => {
  if (!_teamsDB) {
    const pouch_options = pouchOptions();
    const dbName = config.couchdbInternalUrl + '/' + TEAMS_DB_NAME;
    try {
      _teamsDB = new PouchDB(dbName, pouch_options);
    } catch (error) {
      throw new Exceptions.InternalSystemError(
        'Error occurred while getting teams database.'
      );
    }
  }
  return _teamsDB;
};

/** Lazy Pouch handle for the map-assets database (layers and survey links). */
export const getMapAssetsDB = (): MapAssetsDB => {
  if (!_mapAssetsDB) {
    const pouch_options = pouchOptions();
    const dbName = config.couchdbInternalUrl + '/' + MAP_ASSETS_DB_NAME;
    try {
      _mapAssetsDB = new PouchDB(dbName, pouch_options);
    } catch (error) {
      throw new Exceptions.InternalSystemError(
        'Error occurred while getting map assets database.'
      );
    }
  }
  return _mapAssetsDB;
};

export const getTombstoneDB = (): TombstoneDB => {
  if (!_tombstoneDB) {
    const pouch_options = pouchOptions();
    const dbName = config.couchdbInternalUrl + '/' + TOMBSTONE_DB_NAME;
    try {
      _tombstoneDB = new PouchDB(dbName, pouch_options);
    } catch (error) {
      throw new Exceptions.InternalSystemError(
        'Error occurred while getting tombstone database.'
      );
    }
  }
  return _tombstoneDB;
};

/**
 * Returns the data DB for a given project - involves fetching the project
 * doc and then fetching the corresponding data db
 * @param projectID The project ID to use
 * @returns The data DB for this project or undefined if not found
 */
export const getDataDb = async (
  projectID: ProjectID
): Promise<DatabaseInterface<ProjectDataObject>> => {
  // Get the projects DB
  const projectsDB = localGetProjectsDb();
  if (!projectsDB) {
    throw new Exceptions.InternalSystemError(
      'Could not fetch the projects DB. Contact system administrator.'
    );
  }

  // Get the project doc for the given ID
  const projectDoc = await projectsDB.get(projectID);
  if (!projectDoc) {
    throw new Exceptions.ItemNotFoundException(
      'Cannot find the given project ID in the projects database.'
    );
  }

  return openDataDbForProject(projectDoc);
};

/**
 * Opens a project's data DB from a project document (or listing row) the
 * caller already holds, without re-reading the projects DB.
 */
export const openDataDbForProject = (
  project: ProjectDataDbRef
): DatabaseInterface<ProjectDataObject> => {
  // Now get the metadata DB from the project document (and be backwards
  // compatible)
  const db = project.dataDb ?? project.data_db;
  if (!db) {
    throw new Exceptions.InternalSystemError(
      "The given project document does not contain a mandatory reference to it's data database. Unsure how to fetch data DB. Aborting."
    );
  }

  // Build the pouch connection for this DB
  const dbUrl = config.couchdbInternalUrl + '/' + db.db_name;
  const pouch_options = pouchOptions();
  // Authorize against this DB
  if (config.localCouchdbAuth !== undefined) {
    pouch_options.auth = config.localCouchdbAuth;
  }
  return new PouchDB(dbUrl, pouch_options);
};

const openCouchDatabaseByName = (dbName: string): DatabaseInterface => {
  const pouch_options = pouchOptions();
  const dbUrl = config.couchdbInternalUrl + '/' + dbName;
  if (config.localCouchdbAuth !== undefined) {
    pouch_options.auth = config.localCouchdbAuth;
  }
  return new PouchDB(dbUrl, pouch_options);
};

/**
 * Opens an authenticated CouchDB handle for migrations and other server-side
 * callers.
 *
 * - With {@link dbType}: {@link id} is interpreted per kind (e.g. project id for DATA).
 * - Without {@link dbType}: {@link id} is the Couch database name to open directly.
 */
export const getDbById: GetDbById = async ({dbType, id}) => {
  if (dbType === undefined) {
    return openCouchDatabaseByName(id);
  }

  switch (dbType) {
    case DatabaseType.AUTH:
      return getAuthDB();
    case DatabaseType.DATA:
      return getDataDb(id as ProjectID);
    case DatabaseType.INVITES:
      return getInvitesDB();
    case DatabaseType.PEOPLE:
      return getUsersDB();
    case DatabaseType.PROJECTS:
      return localGetProjectsDb();
    case DatabaseType.TEMPLATES:
      return getTemplatesDb();
    case DatabaseType.TEAMS:
      return getTeamsDB();
    case DatabaseType.MAP_ASSETS:
      return getMapAssetsDB();
    case DatabaseType.TOMBSTONE:
      return getTombstoneDB();
    default: {
      const _exhaustive: never = dbType;
      throw new Exceptions.InternalSystemError(
        `Unsupported database type for getDbById: ${_exhaustive}`
      );
    }
  }
};

const DB_INIT_LOG = '[db-initialisation]';

/**
 * How many projects or databases startup works on at once for its light
 * per-item steps: checking design/security documents, opening data DB
 * handles and the per-project uiSpec walk. The items are independent of each
 * other there, so the only shared resource is CouchDB itself. Work for one
 * item stays sequential, so this is also the cap on in-flight CouchDB
 * requests from these steps.
 */
export const DB_INIT_CONCURRENCY = 8;

/**
 * How many project data DBs are migrated at once. Lower than
 * {@link DB_INIT_CONCURRENCY} because a pending migration scans and rewrites
 * every document in the database. Safe to run side by side only while every
 * DATA migration step stays inside its own database (true of all current
 * steps); drop this to 1 if a step ever reads or writes another data DB.
 */
const DATA_DB_MIGRATION_CONCURRENCY = 4;

type PendingProxyAclTarget = {
  projectId: string;
  dbName: string;
  dataDb: DatabaseInterface<ProjectDataObject>;
  forceSetup?: boolean;
};

/**
 * Ensure `dbacl` is patched onto `_design/acl` for one project data DB and
 * record the resulting `proxyAcl` hash in `db-setup`. Shared by both
 * `initialiseDataDb` and the background reconciler so there is one path.
 *
 * Returns `true` when up-to-date or patched (or when the proxy is disabled),
 * and `false` when `_design/acl` is still missing or an error occurred while
 * `COUCH_AUTH_PROXY_ENABLED` is true.
 */
const trySyncDataDbProxyAcl = async ({
  projectId,
  dbName,
  dataDb,
  forceSetup = false,
}: PendingProxyAclTarget): Promise<boolean> => {
  try {
    const setupStore = getMigrationDbStore();
    const proxyAclHash = await hashProxyAclState({
      projectId,
      proxyEnabled: config.couchAuthProxyEnabled,
    });
    const proxyAclUpToDate =
      !forceSetup &&
      (await isProxyAclUpToDate({
        setupStore,
        dbName,
        hash: proxyAclHash,
      }));
    if (proxyAclUpToDate) {
      return true;
    }

    const result = await ensureProjectDataDbAcl({
      projectId,
      dbName,
      db: dataDb,
      requireProxyDdoc: false,
      ensureShapeDoc: false,
    });
    if (
      result.status !== 'missing_proxy_ddoc' ||
      !config.couchAuthProxyEnabled
    ) {
      await recordProxyAclState({
        setupStore,
        dbName,
        hash: proxyAclHash,
      });
      return true;
    }
    return false;
  } catch (e) {
    console.warn(
      `Warning: could not warm/patch proxy ACL for ${dbName}:`,
      e instanceof Error ? e.message : e
    );
    return false;
  }
};

const proxyAclReconciler = createProxyAclReconciler<PendingProxyAclTarget>({
  reconcile: (_dbName, target) => trySyncDataDbProxyAcl(target),
  onResolvedAll: rounds => {
    console.log(
      `${DB_INIT_LOG} Reconciled proxy ACL for all pending data DB(s) after ${rounds} retry round(s)`
    );
  },
  onExhausted: (remaining, rounds) => {
    console.error(
      `${DB_INIT_LOG} Proxy ACL reconciliation exhausted after ${rounds} round(s); ` +
        `still pending (${remaining.length}): ${remaining.join(', ')}. ` +
        `Run 'pnpm --filter=@faims3/api run repair-data-db-acl --write' once couch-auth-proxy is healthy.`
    );
  },
});

/**
 * Initialises the database level configuration for a project's data DB. Can
 * create the DB if it doesn't already exist.
 */
export const initialiseDataDb = async ({
  projectId,
  project,
  force = false,
  forceSetup = false,
  onSetupEvent,
  setupDiagnostics,
}: {
  projectId: string;
  // Already-loaded project document or listing row; read from the projects
  // DB when omitted
  project?: ProjectDataDbRef;
  force?: boolean;
  // Push design/security even when the db-setup record says up to date
  forceSetup?: boolean;
  onSetupEvent?: (event: DbSetupEvent) => void;
  setupDiagnostics?: DbSetupDiagnostics;
}): Promise<DatabaseInterface<ProjectDataObject>> => {
  // Are we in a testing environment?
  const isTesting = process.env.NODE_ENV === 'test';

  console.log(
    `${DB_INIT_LOG} Initialising data DB for project ${projectId} (force=${force})`
  );

  // Get the metadata DB
  const projectDoc = project ?? (await localGetProjectsDb().get(projectId));
  const dataDb = openDataDbForProject(projectDoc);
  const dbName = dataDbNameForProject({
    project: projectDoc,
    fallbackName: `data-${projectId}`,
  });

  try {
    // Writes the data DB's db-setup record (design + security) in the
    // migrations DB. Survey create, restore, and seeds all come through here.
    await applyVersionedInitialisation({
      db: dataDb,
      content: initDataDB({projectId}),
      setupType: DatabaseType.DATA,
      dbName,
      setupStore: getMigrationDbStore(),
      applyPermissions: !isTesting,
      forceDefaultDoc: force,
      forceSetup,
      diagnostics: setupDiagnostics,
      onEvent: onSetupEvent ?? handleDbSetupEvent,
    });
  } catch (e) {
    console.error(
      `${DB_INIT_LOG} Failed to initialise data DB for project ${projectId}`,
      e
    );
    throw new Exceptions.InternalSystemError(
      `An error occurred while initialising the data DB for project ${projectId}!... ${e}`
    );
  }

  // When COUCH_AUTH_PROXY_ENABLED: patch FAIMS `dbacl` (warming via
  // COUCH_AUTH_PROXY_INTERNAL_URL / COUCHDB_PUBLIC_URL if `_design/acl` is
  // absent). If the proxy is still starting/unreachable, enqueue for bounded
  // background reconciliation so Conductor self-heals once the proxy is up.
  // In unit tests there is usually no proxy — skip rather than fail init.
  if (!isTesting) {
    const synced = await trySyncDataDbProxyAcl({
      projectId,
      dbName,
      dataDb,
      forceSetup,
    });
    if (synced) {
      proxyAclReconciler.markResolved(dbName);
    } else if (config.couchAuthProxyEnabled) {
      proxyAclReconciler.enqueue(dbName, {
        projectId,
        dbName,
        dataDb,
        forceSetup,
      });
    }
  }

  return dataDb;
};

const dataDbNameForProjectRef = (project: ProjectDataDbRef): string =>
  dataDbNameForProject({
    project,
    fallbackName: `data-${project._id}`,
  });

/**
 * Records a newly created project data DB as already at the current schema
 * version. Must only be called on true create paths — not restore or startup
 * re-init, which may load legacy documents afterwards.
 */
export const registerDataDbAtCurrentVersion = async ({
  project,
  launchedBy = 'system',
}: {
  project: ProjectDataDbRef;
  launchedBy?: string;
}) =>
  registerDbAtCurrentVersion({
    dbType: DatabaseType.DATA,
    dbName: dataDbNameForProjectRef(project),
    migrationDb: getMigrationDb(),
    launchedBy,
  });

/**
 * Drops the migration document for a project data DB that has been deleted.
 */
export const unregisterDataDbMigration = async ({
  project,
}: {
  project: ProjectDataDbRef;
}) => {
  const dbName = dataDbNameForProjectRef(project);
  proxyAclReconciler.markResolved(dbName);
  const removed = await unregisterDbMigrationDoc({
    dbType: DatabaseType.DATA,
    dbName,
    migrationDb: getMigrationDb(),
  });
  try {
    await unregisterDbSetupDoc({
      setupType: DatabaseType.DATA,
      dbName,
      setupStore: getMigrationDbStore(),
    });
  } catch (error) {
    console.error(
      `${DB_INIT_LOG} Failed to remove db-setup document for ${dbName}`,
      error
    );
  }
  return removed;
};

/**
 * Critical method which initialises all databases, including remotely on the
 * configured couch instance.
 *
 * This systematically generates a set of initialisation content from the data
 * model, then applies this initialisation using a helper method in the data
 * model.
 *
 * Some local information is injected as part of the config generation step -
 * e.g. conductor name/description.
 *
 * Also initialises keys based on the configured key service.
 *
 * If force = true, documents will always be written, even if it already exists.
 *
 * If pushKeys = true, will update the public keys
 *
 * If forceSetup = true, design and security documents are pushed (and their
 * db-setup records rewritten) even when the record says they are up to date.
 * Recorded versions ahead of this build are still left alone.
 *
 * @param force Write on clash
 */
export const initialiseDbAndKeys = async ({
  force = false,
  forceSetup = false,
  pushKeys = true,
  onSetupEvent,
  setupDiagnostics,
}: {
  force?: boolean;
  forceSetup?: boolean;
  // Should we push the key configuration?
  pushKeys?: boolean;
  onSetupEvent?: (event: DbSetupEvent) => void;
  setupDiagnostics?: DbSetupDiagnostics;
}) => {
  // Are we in a testing environment?
  const isTesting = process.env.NODE_ENV === 'test';
  const ownedLog = onSetupEvent ? undefined : createDbSetupRunLogger();
  const onEvent = onSetupEvent ?? ownedLog!.onEvent;

  console.log(
    `${DB_INIT_LOG} Starting (force=${force}, forceSetup=${forceSetup}, pushKeys=${pushKeys})`
  );

  const globalDbs: {
    setupType: DbSetupType;
    dbName: string;
    db: DatabaseInterface;
    content: InitialisationContent;
  }[] = [
    {
      setupType: DatabaseType.AUTH,
      dbName: AUTH_DB_NAME,
      db: getAuthDB(),
      content: initAuthDB({}),
    },
    {
      setupType: DatabaseType.PROJECTS,
      dbName: PROJECTS_DB_NAME,
      db: localGetProjectsDb(),
      content: initProjectsDB({}),
    },
    {
      setupType: DatabaseType.TEMPLATES,
      dbName: TEMPLATES_DB_NAME,
      db: getTemplatesDb(),
      content: initTemplatesDB({}),
    },
    {
      setupType: DatabaseType.PEOPLE,
      dbName: PEOPLE_DB_NAME,
      db: getUsersDB(),
      content: initPeopleDB({}),
    },
    {
      setupType: DatabaseType.INVITES,
      dbName: INVITE_DB_NAME,
      db: getInvitesDB(),
      content: initInvitesDB({}),
    },
    {
      setupType: DatabaseType.TEAMS,
      dbName: TEAMS_DB_NAME,
      db: getTeamsDB(),
      content: initTeamsDB({}),
    },
    {
      setupType: DatabaseType.MAP_ASSETS,
      dbName: MAP_ASSETS_DB_NAME,
      db: getMapAssetsDB(),
      content: initMapAssetsDB({}),
    },
    {
      setupType: DatabaseType.TOMBSTONE,
      dbName: TOMBSTONE_DB_NAME,
      db: getTombstoneDB(),
      content: initTombstoneDB({}),
    },
    {
      setupType: 'MIGRATIONS',
      dbName: MIGRATIONS_DB_NAME,
      db: getMigrationDb(),
      content: initMigrationsDB({}),
    },
  ];

  console.log(
    `${DB_INIT_LOG} Initialising ${globalDbs.length} global DB(s): ${globalDbs
      .map(d => d.dbName)
      .join(', ')}`
  );

  const initGlobal = async ({
    setupType,
    dbName,
    db,
    content,
  }: (typeof globalDbs)[number]) => {
    const designIds = content.designDocuments.map(doc => doc._id).join(', ');
    console.log(
      `${DB_INIT_LOG} Initialising global DB ${dbName} (${content.designDocuments.length} design doc(s)${
        designIds ? `: ${designIds}` : ''
      }${content.defaultDocument ? ', default document' : ''}, force=${force}, forceSetup=${forceSetup})`
    );
    try {
      await applyVersionedInitialisation({
        db,
        content,
        setupType,
        dbName,
        setupStore: getMigrationDbStore(),
        applyPermissions: !isTesting,
        forceDefaultDoc: force,
        forceSetup,
        diagnostics: setupDiagnostics,
        onEvent,
      });
    } catch (e) {
      console.error(
        `${DB_INIT_LOG} Failed to initialise global DB ${dbName}`,
        e
      );
      throw new Exceptions.InternalSystemError(
        `An error occurred while initialising the ${dbName} database!...` + e
      );
    }
  };

  // Migrations DB first so its design docs (kind-aware views) and its own
  // db-setup record exist before other databases write setup docs into it.
  const migrationsEntry = globalDbs.find(
    entry => entry.setupType === 'MIGRATIONS'
  );
  const otherGlobalDbs = globalDbs.filter(
    entry => entry.setupType !== 'MIGRATIONS'
  );
  try {
    if (migrationsEntry) {
      await initGlobal(migrationsEntry);
    }
    await mapWithConcurrencyLimit({
      items: otherGlobalDbs,
      concurrency: DB_INIT_CONCURRENCY,
      mapper: initGlobal,
    });

    // For each project, ensure the data DBs are also initialised/synced
    const projects = await getAllProjectsListing();
    console.log(
      `${DB_INIT_LOG} Found ${projects.length} project(s); initialising data DBs (up to ${DB_INIT_CONCURRENCY} at a time)`
    );

    // One data DB per project, each independent of the others. The first
    // failure still aborts initialisation.
    await mapWithConcurrencyLimit({
      items: projects,
      concurrency: DB_INIT_CONCURRENCY,
      mapper: project =>
        initialiseDataDb({
          projectId: project._id,
          project,
          force,
          forceSetup,
          onSetupEvent: onEvent,
          setupDiagnostics,
        }),
    });
  } finally {
    ownedLog?.flush();
  }

  if (pushKeys) {
    console.log(`${DB_INIT_LOG} Pushing JWT key configuration`);
    try {
      await initialiseJWTKey();
    } catch (error) {
      console.error(
        `${DB_INIT_LOG} Failed to push JWT key configuration`,
        error
      );
      throw error;
    }
  } else {
    console.log(
      `${DB_INIT_LOG} Skipping JWT key configuration (pushKeys=false)`
    );
  }

  console.log(`${DB_INIT_LOG} Completed`);
};

/**
 * Migrate every project's data DB to the current target version.
 *
 * Used after a full stack init and after backup restore (restored record
 * documents may predate data v2 `updatedAt`).
 */
export const migrateAllProjectDataDbs = async () => {
  const projects = await getAllProjectsListing();
  console.log(
    `[migrate] Found ${projects.length} project(s); opening data DBs`
  );

  const {queued: dataDbs, skipped: skippedDataDbs} =
    await collectProjectDataDbs({
      projects,
      openDataDb: async (projectId: string) =>
        (await getDataDb(projectId)) as DatabaseInterface,
      // Each open is one project-document read
      concurrency: DB_INIT_CONCURRENCY,
    });

  for (const {projectId, dbName} of dataDbs) {
    console.log(
      `[migrate] Queued data DB for project ${projectId} (${dbName})`
    );
  }
  for (const {projectId, error} of skippedDataDbs) {
    console.error(
      `[migrate] Failed to open data DB for project ${projectId}; skipping`,
      error
    );
  }

  if (projects.length > 0 && dataDbs.length === 0) {
    console.error(
      `[migrate] ${projects.length} project(s) found but 0 data DBs queued — data migrations will not run`
    );
  } else {
    console.log(
      `[migrate] Migrating ${dataDbs.length} data DB(s): ${
        dataDbs.map(d => d.dbName).join(', ') || '(none)'
      }`
    );
  }

  await migrateDbs({
    dbs: dataDbs,
    migrationDb: getMigrationDb(),
    userId: 'system',
    getDbById,
    concurrency: DATA_DB_MIGRATION_CONCURRENCY,
  });
};

/**
 * Initialises and then migrates all databases.
 *
 * Used by `pnpm migrate-with-keys` and by API startup (the latter
 * serialises this call behind the startup migration lock when
 * `STARTUP_MIGRATION_LOCK_ENABLED` is on). The manual scripts pass
 * `forceSetup`; startup does not, and trusts the db-setup records.
 */
export const initialiseAndMigrateDBs = async ({
  force = false,
  forceSetup = false,
  pushKeys = true,
  setupDiagnostics,
}: {
  force?: boolean;
  // Push design/security even when db-setup records say up to date
  forceSetup?: boolean;
  // Should we push the key configuration?
  pushKeys?: boolean;
  setupDiagnostics?: DbSetupDiagnostics;
}) => {
  const setupLog = createDbSetupRunLogger();
  try {
    await initialiseDbAndKeys({
      force,
      forceSetup,
      pushKeys,
      onSetupEvent: setupLog.onEvent,
      setupDiagnostics,
    });
  } finally {
    setupLog.flush();
  }

  let dbs: {dbType: DATABASE_TYPE; dbName: string; db: DatabaseInterface}[] = [
    {db: getAuthDB(), dbType: DatabaseType.AUTH, dbName: AUTH_DB_NAME},
    {
      db: getInvitesDB(),
      dbType: DatabaseType.INVITES,
      dbName: INVITE_DB_NAME,
    },
    {db: getUsersDB(), dbType: DatabaseType.PEOPLE, dbName: PEOPLE_DB_NAME},
    {
      db: localGetProjectsDb(),
      dbType: DatabaseType.PROJECTS,
      dbName: PROJECTS_DB_NAME,
    },
    {
      db: getTemplatesDb(),
      dbType: DatabaseType.TEMPLATES,
      dbName: TEMPLATES_DB_NAME,
    },
    {
      db: getTeamsDB(),
      dbType: DatabaseType.TEAMS,
      dbName: TEAMS_DB_NAME,
    },
    {
      db: getMapAssetsDB(),
      dbType: DatabaseType.MAP_ASSETS,
      dbName: MAP_ASSETS_DB_NAME,
    },
    {
      db: getTombstoneDB(),
      dbType: DatabaseType.TOMBSTONE,
      dbName: TOMBSTONE_DB_NAME,
    },
  ];

  // Migrate these first. Deliberately one at a time, in this order: global
  // migrations can read other databases, so they are not independent.
  const migrationsDb = getMigrationDb();
  console.log(
    `[migrate] Migrating ${dbs.length} global DB(s): ${dbs
      .map(d => `${d.dbType}:${d.dbName}`)
      .join(', ')}`
  );
  await migrateDbs({
    dbs,
    migrationDb: migrationsDb,
    userId: 'system',
    getDbById,
  });

  await migrateAllProjectDataDbs();

  // For users, we also establish an admin user, if not already present
  // do this after all migrations so we know the db is up to date
  await registerAdminUser();
};

// Initialize nano instance
let _nanoInstance: Nano.ServerScope | undefined;

const getNanoInstance = async (): Promise<Nano.ServerScope> => {
  if (!_nanoInstance) {
    // Create nano instance without auth in the URL
    _nanoInstance = Nano(config.couchdbInternalUrl);
  }

  // Authenticate if we have credentials - if we haven't then this isn't going to work anyway...
  // note that we do this every time even though we get a cookie and could use that
  // cookie expires every 600s so to be safe we re-authenticate each time
  if (config.localCouchdbAuth) {
    await _nanoInstance.auth(
      config.localCouchdbAuth.username,
      config.localCouchdbAuth.password
    );
  } else {
    console.error("No local CouchDB auth configured - can't talk to CouchDB!");
  }

  return _nanoInstance;
};

/** Nano document scope for the mapassets database (metadata only). */
export const getMapAssetsNano = async (): Promise<
  Nano.DocumentScope<unknown>
> => {
  const nano = await getNanoInstance();
  return nano.use(MAP_ASSETS_DB_NAME);
};

/** Lists all database names on the configured CouchDB server. */
export const listCouchDatabaseNames = async (): Promise<string[]> => {
  const nano = await getNanoInstance();
  return nano.db.list();
};

/** Permanently deletes a CouchDB database by name. */
export const destroyCouchDatabase = async (dbName: string): Promise<void> => {
  const nano = await getNanoInstance();
  await nano.db.destroy(dbName);
};

/** Compacts a CouchDB database by name (reclaims revision bodies). */
export const compactCouchDatabase = async (dbName: string): Promise<void> => {
  const nano = await getNanoInstance();
  await nano.db.compact(dbName);
};

/**
 * Returns the data DB for a given project using nano-couchdb
 * @param projectID The project ID to use
 * @returns The nano document scope for this project's data DB
 */
export const getNanoDataDb = async (
  projectID: ProjectID
): Promise<Nano.DocumentScope<ProjectDataObject>> => {
  const nano = await getNanoInstance();
  // Get the projects DB
  const projectsDB = nano.db.use('projects');
  try {
    // Get the project document
    const projectDoc = await projectsDB.get(projectID);
    // Extract the data DB name (with backwards compatibility)
    const db: PossibleConnectionInfo =
      (projectDoc as any).dataDb || (projectDoc as any).data_db;
    if (!db || !db.db_name) {
      throw new Exceptions.InternalSystemError(
        'The given project document does not contain a mandatory reference to its data database.'
      );
    }
    // Return the nano document scope for the data DB
    return nano.db.use<ProjectDataObject>(db.db_name);
  } catch (error: any) {
    if (error.statusCode === 404) {
      throw new Exceptions.ItemNotFoundException(
        'Cannot find the given project ID in the projects database.'
      );
    }
    throw new Exceptions.InternalSystemError(
      `Error fetching data DB for project ${projectID}: ${error.message}`
    );
  }
};
