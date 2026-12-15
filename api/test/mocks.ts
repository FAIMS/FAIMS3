// SPDX-License-Identifier: Apache-2.0
import PouchDB from 'pouchdb';
import PouchDBFind from 'pouchdb-find';
PouchDB.plugin(require('pouchdb-adapter-memory')); // enable memory adapter for testing
PouchDB.plugin(PouchDBFind);

import {
  DatabaseInterface,
  DBCallbackObject,
  ProjectID,
} from '@faims3/data-model';
import {config} from '../src/buildconfig';
import {
  getAuthDB,
  getDirectoryDB,
  getInvitesDB,
  getMapAssetsDB,
  getMigrationDb,
  getTeamsDB,
  getTemplatesDb,
  getTombstoneDB,
  getUsersDB,
  initialiseDbAndKeys,
  localGetProjectsDb,
} from '../src/couchdb';
import {
  getCouchUserFromEmailOrUserId,
  registerAdminUser,
  saveCouchUser,
} from '../src/couchdb/users';

export const databaseList: any = {};

// Track which PouchDB instances have received any write since the last reset
// so untouched databases can be skipped in O(1) without scanning allDocs().
const WRITE_TRACKED = Symbol('faims3.writeTracked');
const dirtyFromBaseline = new WeakSet<object>();
const dirtyFromBackup = new WeakSet<object>();
const dirtyFromSeeded = new WeakSet<object>();

const MUTATING_METHODS = [
  'put',
  'post',
  'bulkDocs',
  'remove',
  'putAttachment',
  'removeAttachment',
  'createIndex',
  'deleteIndex',
] as const;

const trackDbWrites = (db: DatabaseInterface) => {
  const anyDb = db as any;
  if (!anyDb || anyDb[WRITE_TRACKED]) return;
  anyDb[WRITE_TRACKED] = true;
  for (const method of MUTATING_METHODS) {
    const orig = anyDb[method];
    if (typeof orig === 'function') {
      anyDb[method] = function (...args: unknown[]) {
        dirtyFromBaseline.add(db);
        dirtyFromBackup.add(db);
        dirtyFromSeeded.add(db);
        return orig.apply(this, args);
      };
    }
  }
};

export const isDbDirtyFromSeeded = (db: DatabaseInterface): boolean =>
  dirtyFromSeeded.has(db);
export const markDbCleanFromSeeded = (db: DatabaseInterface) => {
  dirtyFromSeeded.delete(db);
};
export const markDbDirty = (db: DatabaseInterface) => {
  dirtyFromBaseline.add(db);
  dirtyFromBackup.add(db);
  dirtyFromSeeded.add(db);
};

const getDatabase = async (databaseName: string) => {
  if (databaseList[databaseName] === undefined) {
    // still use the COUCHDB URL setting to be consistent with
    // other bits of the code, but this database will be in memory
    const db = new PouchDB(config.couchdbInternalUrl + '/' + databaseName, {
      adapter: 'memory',
    });
    trackDbWrites(db as unknown as DatabaseInterface);
    databaseList[databaseName] = db;
  }
  return databaseList[databaseName];
};

export const mockGetDataDB = async (project_id: ProjectID) => {
  const databaseName = 'data-' + project_id;
  return getDatabase(databaseName);
};

const mockShouldDisplayRecord = async () => {
  return true;
};

const clearDB = async (db: DatabaseInterface) => {
  const docs = await db.allDocs();
  if (docs.rows.length === 0) return;
  await db.bulkDocs(
    docs.rows.map(doc => ({
      _id: doc.id,
      _rev: doc.value.rev,
      _deleted: true,
    }))
  );
};

// Baseline document revisions captured right after a full initialiseDbAndKeys()
// so subsequent resets can strip only test-written documents and skip rebuilding
// design/setup docs whenever every baseline doc is still intact.
let baselineByDb: Map<DatabaseInterface, Map<string, string>> | null = null;

// Cached document template for the seeded admin user (computed once via the
// real registerAdminUser path per worker process, keyed by password).
let cachedAdminDoc: {
  password: string;
  doc: Record<string, any>;
} | null = null;

const getAllGlobalDbs = (): DatabaseInterface[] => {
  const dbs = [
    getUsersDB(),
    getAuthDB(),
    localGetProjectsDb(),
    getInvitesDB(),
    getTemplatesDb(),
    getTeamsDB(),
    getTombstoneDB(),
    getMigrationDb(),
    getDirectoryDB(),
    getMapAssetsDB(),
  ];
  for (const db of dbs) {
    trackDbWrites(db);
  }
  return dbs;
};

const clearToBaseline = async (
  db: DatabaseInterface,
  baseline: Map<string, string>
): Promise<boolean> => {
  if (!dirtyFromBaseline.has(db)) {
    return true;
  }
  const docs = await db.allDocs();
  const toDelete: Array<{_id: string; _rev: string; _deleted: boolean}> = [];
  let matchedBaseline = 0;
  for (const row of docs.rows) {
    const expectedRev = baseline.get(row.id);
    if (expectedRev !== undefined) {
      if (row.value.rev === expectedRev) {
        matchedBaseline++;
      }
    } else {
      toDelete.push({_id: row.id, _rev: row.value.rev, _deleted: true});
    }
  }
  if (toDelete.length > 0) {
    await db.bulkDocs(toDelete);
  }
  const ok = matchedBaseline === baseline.size;
  if (ok) {
    dirtyFromBaseline.delete(db);
  }
  return ok;
};

const captureBaseline = async (dbs: DatabaseInterface[]) => {
  const next = new Map<DatabaseInterface, Map<string, string>>();
  await Promise.all(
    dbs.map(async db => {
      const docs = await db.allDocs();
      const map = new Map<string, string>();
      for (const row of docs.rows) {
        map.set(row.id, row.value.rev);
      }
      next.set(db, map);
      dirtyFromBaseline.delete(db);
    })
  );
  baselineByDb = next;
};

export const getOrComputeAdminDocTemplate = async (): Promise<Record<
  string,
  any
> | null> => {
  if (!config.localCouchdbAuth) return null;
  const pwd = config.localCouchdbAuth.password;
  if (cachedAdminDoc && cachedAdminDoc.password === pwd) {
    return cachedAdminDoc.doc;
  }
  await registerAdminUser();
  const saved = await getCouchUserFromEmailOrUserId('admin');
  if (saved) {
    const {_rev: _ignoredRev, ...template} = saved as any;
    cachedAdminDoc = {
      password: pwd,
      doc: structuredClone(template),
    };
    return cachedAdminDoc.doc;
  }
  return null;
};

const seedAdminUserFast = async () => {
  if (!config.localCouchdbAuth) return;
  const pwd = config.localCouchdbAuth.password;
  if (cachedAdminDoc && cachedAdminDoc.password === pwd) {
    await saveCouchUser(structuredClone(cachedAdminDoc.doc) as any);
    return;
  }
  await getOrComputeAdminDocTemplate();
};

// Snapshot of a restored backup's projects/data/migrations DB revs and
// non-attachment JSON docs so backup tests can skip re-parsing and re-hashing
// the 53 MB backup.jsonl. Untouched DBs verify in O(1); small mutations to
// non-attachment docs or extra data DBs are delta-repaired in milliseconds;
// any mutation to an attachment doc falls back to a full clean re-restore.
interface DbBackupSnapshot {
  revs: Map<string, string>;
  nonAttachmentDocs: Map<string, Record<string, any>>;
}

interface BackupSnapshot {
  filename: string;
  projects: DbBackupSnapshot;
  migrations: DbBackupSnapshot;
  dataDbs: Map<string, DbBackupSnapshot>;
}

let activeBackupSnapshot: BackupSnapshot | null = null;

const snapshotDbForBackup = async (
  db: DatabaseInterface
): Promise<DbBackupSnapshot> => {
  const docs = await db.allDocs({include_docs: true});
  const revs = new Map<string, string>();
  const nonAttachmentDocs = new Map<string, Record<string, any>>();
  for (const row of docs.rows) {
    revs.set(row.id, row.value.rev);
    const doc = row.doc as Record<string, any> | undefined;
    if (doc && !doc._attachments) {
      const {_rev: _ignoredRev, ...rest} = doc;
      nonAttachmentDocs.set(row.id, structuredClone(rest));
    }
  }
  dirtyFromBackup.delete(db);
  return {revs, nonAttachmentDocs};
};

const repairDbToBackupSnapshot = async (
  db: DatabaseInterface,
  snap: DbBackupSnapshot
): Promise<boolean> => {
  if (!dirtyFromBackup.has(db)) {
    return true;
  }
  const docs = await db.allDocs();
  const currentRevs = new Map<string, string>();
  const bulkOps: Array<Record<string, any>> = [];
  const repairedIds: string[] = [];

  for (const row of docs.rows) {
    currentRevs.set(row.id, row.value.rev);
    if (!snap.revs.has(row.id)) {
      bulkOps.push({_id: row.id, _rev: row.value.rev, _deleted: true});
    }
  }

  for (const [id, expectedRev] of snap.revs.entries()) {
    const curRev = currentRevs.get(id);
    if (curRev === expectedRev) continue;
    const template = snap.nonAttachmentDocs.get(id);
    if (!template) {
      // Attachment doc was modified or deleted — require full clean restore.
      return false;
    }
    bulkOps.push(
      curRev !== undefined
        ? {...structuredClone(template), _rev: curRev}
        : structuredClone(template)
    );
    repairedIds.push(id);
  }

  if (bulkOps.length > 0) {
    const results = await db.bulkDocs(bulkOps as any);
    for (const res of results as any[]) {
      if (!res || res.error || !res.ok) {
        return false;
      }
      if (repairedIds.includes(res.id) && res.rev) {
        snap.revs.set(res.id, res.rev);
      }
    }
  }

  dirtyFromBackup.delete(db);
  return true;
};

export const isActiveBackupIntact = async (
  filename: string
): Promise<boolean> => {
  if (!activeBackupSnapshot || activeBackupSnapshot.filename !== filename) {
    return false;
  }
  const currentDataDbKeys = Object.keys(databaseList).filter(k =>
    k.startsWith('data-')
  );
  // Every expected backup data DB must still exist.
  for (const expectedKey of activeBackupSnapshot.dataDbs.keys()) {
    if (!databaseList[expectedKey]) return false;
  }
  // Destroy any extra data DBs created by a previous test.
  const extraKeys = currentDataDbKeys.filter(
    k => !activeBackupSnapshot!.dataDbs.has(k)
  );
  if (extraKeys.length > 0) {
    await Promise.all(
      extraKeys.map(async k => {
        const db = databaseList[k];
        delete databaseList[k];
        if (db) await db.destroy();
      })
    );
  }
  const checks = await Promise.all([
    repairDbToBackupSnapshot(
      localGetProjectsDb(),
      activeBackupSnapshot.projects
    ),
    repairDbToBackupSnapshot(getMigrationDb(), activeBackupSnapshot.migrations),
    ...[...activeBackupSnapshot.dataDbs.entries()].map(([key, snap]) =>
      repairDbToBackupSnapshot(databaseList[key], snap)
    ),
  ]);
  return checks.every(Boolean);
};

export const captureActiveBackupSnapshot = async (filename: string) => {
  const projectsDb = localGetProjectsDb();
  trackDbWrites(projectsDb);
  const projects = await snapshotDbForBackup(projectsDb);
  const projectIds = [...projects.revs.keys()].filter(
    id => !id.startsWith('_design/')
  );
  // Ensure every restored project's data DB is registered in databaseList so
  // subsequent lazy opens via mockGetDataDB don't look like newly added DBs.
  await Promise.all(projectIds.map(id => mockGetDataDB(id)));

  const dataDbKeys = Object.keys(databaseList).filter(k =>
    k.startsWith('data-')
  );
  const [migrations, dataEntries] = await Promise.all([
    snapshotDbForBackup(getMigrationDb()),
    Promise.all(
      dataDbKeys.map(
        async key =>
          [key, await snapshotDbForBackup(databaseList[key])] as const
      )
    ),
  ]);
  activeBackupSnapshot = {
    filename,
    projects,
    migrations,
    dataDbs: new Map(dataEntries),
  };
};

export const clearActiveBackupSnapshot = () => {
  activeBackupSnapshot = null;
};

export const resetNonBackupGlobalDatabases = async (options?: {
  skipUsersDb?: boolean;
  skipSeedAdmin?: boolean;
}): Promise<boolean> => {
  if (baselineByDb === null) return false;
  const nonBackupDbs: DatabaseInterface[] = [
    ...(options?.skipUsersDb ? [] : [getUsersDB()]),
    getAuthDB(),
    getInvitesDB(),
    getTemplatesDb(),
    getTeamsDB(),
    getTombstoneDB(),
    getDirectoryDB(),
    getMapAssetsDB(),
  ];
  for (const db of nonBackupDbs) {
    trackDbWrites(db);
  }
  if (!nonBackupDbs.every(db => baselineByDb!.has(db))) return false;
  const results = await Promise.all(
    nonBackupDbs.map(db => clearToBaseline(db, baselineByDb!.get(db)!))
  );
  if (!results.every(Boolean)) return false;
  if (!options?.skipUsersDb && !options?.skipSeedAdmin) {
    await seedAdminUserFast();
  }
  return true;
};

export const resetDatabases = async (options?: {
  skipSeedAdmin?: boolean;
  skipUsersDb?: boolean;
}) => {
  activeBackupSnapshot = null;
  const globalDbs = getAllGlobalDbs();
  const usersDb = getUsersDB();
  const dbsToReset = options?.skipUsersDb
    ? globalDbs.filter(db => db !== usersDb)
    : globalDbs;

  const extraDbs: DatabaseInterface[] = [];
  for (const dbKey of Object.keys(databaseList)) {
    const toClear = ['metadata', 'projects'];
    if (toClear.some(prefix => dbKey.startsWith(prefix))) {
      extraDbs.push(databaseList[dbKey]);
    }
  }

  let baselineIntact = false;
  if (baselineByDb !== null && globalDbs.every(db => baselineByDb!.has(db))) {
    const [results] = await Promise.all([
      Promise.all(
        dbsToReset.map(db => clearToBaseline(db, baselineByDb!.get(db)!))
      ),
      Promise.all(extraDbs.map(clearDB)),
    ]);
    baselineIntact = results.every(Boolean);
  }

  if (!baselineIntact) {
    await Promise.all([...globalDbs.map(clearDB), ...extraDbs.map(clearDB)]);
    await initialiseDbAndKeys({force: true});
    await captureBaseline(globalDbs);
  }

  if (!options?.skipSeedAdmin && !options?.skipUsersDb) {
    await seedAdminUserFast();
  }
  return baselineIntact;
};

export const cleanDataDBS = async () => {
  const entries = Object.entries(databaseList) as Array<
    [string, DatabaseInterface | undefined]
  >;
  if (entries.length === 0) return;
  for (const [name] of entries) {
    delete databaseList[name];
  }
  await Promise.all(
    entries.map(async ([name, db]) => {
      if (db !== undefined) {
        try {
          await db.destroy();
        } catch (err) {
          console.log('error db ', name);
          console.log(err);
        }
      }
    })
  );
};
// register our mock database clients with the module
export const callbackObject: DBCallbackObject = {
  getDataDB: mockGetDataDB,
  shouldDisplayRecord: mockShouldDisplayRecord,
};
