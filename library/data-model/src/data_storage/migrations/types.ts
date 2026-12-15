// SPDX-License-Identifier: Apache-2.0
import {DatabaseInterface} from '../../types';

/**
 * Open a database for migrations.
 *
 * - With {@link dbType}: {@link id} is interpreted per kind (e.g. project id for DATA).
 * - Without {@link dbType}: {@link id} is the Couch database name to open directly.
 */
export type GetDbByIdParams = {
  id: string;
  dbType?: DATABASE_TYPE;
};

export type GetDbById = (params: GetDbByIdParams) => Promise<DatabaseInterface>;

export type MigrationContext = {
  getDbById: GetDbById;
  /**
   * Username stored as `createdBy` on migrated audit fields when legacy data has
   * no creator. Defaults to {@link DEFAULT_MIGRATION_CREATED_BY}.
   */
  migrationCreatedBy?: string;
  /**
   * The database currently being migrated. Used for same-DB lookups (e.g. a
   * record reading its head revision) and DB-scoped hooks without going
   * through {@link getDbById}. Optional for unit tests that invoke migration
   * functions directly.
   */
  db?: DatabaseInterface;
  /**
   * Logical Couch database name for {@link db} (e.g. `data-{projectId}`).
   * Prefer this over Pouch `db.name`, which is a full URL for remote handles.
   */
  dbName?: string;
};

// Check if we are testing
export const IS_TESTING = process.env.NODE_ENV === 'test';

export enum DatabaseType {
  AUTH = 'AUTH',
  DATA = 'DATA',
  INVITES = 'INVITES',
  PEOPLE = 'PEOPLE',
  PROJECTS = 'PROJECTS',
  TEMPLATES = 'TEMPLATES',
  TEAMS = 'TEAMS',
  MAP_ASSETS = 'MAP_ASSETS',
  TOMBSTONE = 'TOMBSTONE',
}

export const DATABASE_TYPES = [
  DatabaseType.AUTH,
  DatabaseType.DATA,
  DatabaseType.INVITES,
  DatabaseType.PEOPLE,
  DatabaseType.PROJECTS,
  DatabaseType.TEMPLATES,
  DatabaseType.TEAMS,
  DatabaseType.MAP_ASSETS,
  DatabaseType.TOMBSTONE,
] as const;
export type DATABASE_TYPE = (typeof DATABASE_TYPES)[number];

export type DBTargetVersions = {
  [key in DatabaseType]: {defaultVersion: number; targetVersion: number};
};

// update function requires an updated record
type MigrationUpdateFuncReturn = {
  action: 'update';
  updatedRecord: PouchDB.Core.ExistingDocument<any>;
};

type MigrationOtherFuncReturn = {
  action: 'delete' | 'none';
};

export type MigrationFuncReturn =
  | MigrationOtherFuncReturn
  | MigrationUpdateFuncReturn;

export type MigrationFuncRecordInput = PouchDB.Core.ExistingDocument<any>;

export type MigrationFunc = (
  record: MigrationFuncRecordInput,
  context?: MigrationContext
) => MigrationFuncReturn | Promise<MigrationFuncReturn>;

/**
 * Optional once-per-database work run by {@link performMigration} before the
 * per-document loop. Use for design-doc / DB-scoped side effects that must run
 * even when the DB is empty or only contains `_design/*` docs.
 */
export type MigrationBeforeDatabase = (
  context: MigrationContext
) => void | Promise<void>;

export type MigrationDetails = {
  dbType: DATABASE_TYPE;
  from: number;
  description: string;
  to: number;
  migrationFunction: MigrationFunc;
  /** Once-per-DB setup before documents are migrated. */
  beforeDatabase?: MigrationBeforeDatabase;
};
