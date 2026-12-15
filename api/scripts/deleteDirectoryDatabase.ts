// SPDX-License-Identifier: Apache-2.0
/* eslint-disable n/no-process-exit */
/**
 * One-off removal of the retired CouchDB `directory` database.
 *
 * That database held a single admin-only `default` document (display name,
 * description, public URL, and the people/projects database names). The API
 * no longer creates it, and nothing reads it. Server identity is `GET /api/info`.
 *
 * This script destroys only a database named exactly `directory`, and only
 * after inspecting its documents. It also deletes the matching version record
 * and `db-setup` document in the `migrations` database. It does not delete
 * `people`, `projects`, invites, or any per-survey database.
 *
 * Deploy this build and stop the API before running it. An older API process
 * recreates `directory` the next time it starts.
 *
 * Usage (from api/, with .env pointing at the target Couch):
 *   pnpm run delete-directory-database --dry-run
 *   pnpm run delete-directory-database
 *   pnpm run delete-directory-database --yes --confirm='DELETE DIRECTORY DATABASE'
 *
 * `--force` is required when `directory` contains documents other than
 * `default` and design documents. A migration record that says the database
 * named `directory` is some other database type always aborts the run.
 */
import * as readline from 'node:readline';
import PouchDB from 'pouchdb';
import {isMigrationVersionRecord} from '@faims3/data-model';
import {config} from '../src/buildconfig';
import {
  destroyCouchDatabase,
  getMigrationDbStore,
  listCouchDatabaseNames,
  verifyCouchDBConnection,
} from '../src/couchdb';

/** Couch database this script is allowed to destroy. */
export const LEGACY_DIRECTORY_DB_NAME = 'directory';

/** Couch database holding migration version and db-setup records. */
const MIGRATIONS_DB_NAME = 'migrations';

/** Former {@link DatabaseType} value stored on this database's migration records. */
export const LEGACY_DIRECTORY_DB_TYPE = 'DIRECTORY';

/** `_id` of the retired `db-setup` record in the migrations database. */
export const LEGACY_DIRECTORY_SETUP_DOC_ID = 'db-setup::DIRECTORY::directory';

export const DELETE_DIRECTORY_CONFIRMATION = 'DELETE DIRECTORY DATABASE';

const SETUP_DOC_KIND = 'db-setup';

export type DirectoryDocumentRole = 'default' | 'design' | 'unexpected';

export type DirectoryRecordRef = {
  id: string;
  dbType: string;
  dbName: string;
};

export type DirectoryRemovalPlan = {
  /** The Couch database named `directory` is present. */
  databasePresent: boolean;
  documents: Array<{id: string; role: DirectoryDocumentRole}>;
  /** Version records for `DIRECTORY` / `directory` that this script may remove. */
  versionRecords: DirectoryRecordRef[];
  /** `db-setup` records for `DIRECTORY` / `directory` that this script may remove. */
  setupRecords: DirectoryRecordRef[];
  /**
   * Migration rows this script will not touch unless `--force` is set.
   * Their databases are never destroyed.
   */
  extraDirectoryTypedRecords: DirectoryRecordRef[];
  /**
   * The database named `directory` is recorded as another database type, or
   * its contents cannot be recognised. The script stops and deletes nothing.
   */
  hardBlockers: string[];
  /**
   * Unexpected documents inside `directory`, or extra `DIRECTORY` migration
   * rows for a different database name. `--force` is required to continue.
   */
  softBlockers: string[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** The historical `default` document stored in the retired directory database. */
export function isLegacyDirectoryDefaultDocument(doc: unknown): boolean {
  if (!isRecord(doc)) {
    return false;
  }
  const people = doc.people_db;
  const projects = doc.projects_db;
  return (
    typeof doc.name === 'string' &&
    typeof doc.description === 'string' &&
    typeof doc.conductor_url === 'string' &&
    isRecord(people) &&
    typeof people.db_name === 'string' &&
    isRecord(projects) &&
    typeof projects.db_name === 'string'
  );
}

export function classifyDirectoryDocument(
  id: string,
  doc: unknown
): DirectoryDocumentRole {
  if (id.startsWith('_design/')) {
    return 'design';
  }
  if (id === 'default' && isLegacyDirectoryDefaultDocument(doc)) {
    return 'default';
  }
  return 'unexpected';
}

function readIdentity(
  doc: unknown
): {dbType: string; dbName: string} | undefined {
  if (!isRecord(doc)) {
    return undefined;
  }
  if (typeof doc.dbType !== 'string' || typeof doc.dbName !== 'string') {
    return undefined;
  }
  return {dbType: doc.dbType, dbName: doc.dbName};
}

/**
 * Decide what a live Couch snapshot contains. Does not open databases.
 * `directoryDocs` is ignored when `directory` is absent from `databaseNames`.
 */
export function planDirectoryRemoval(input: {
  databaseNames: readonly string[];
  directoryDocs: readonly {id: string; doc: unknown}[];
  migrationDocs: readonly {id: string; doc: unknown}[];
}): DirectoryRemovalPlan {
  const databasePresent = input.databaseNames.includes(
    LEGACY_DIRECTORY_DB_NAME
  );
  const documents = databasePresent
    ? input.directoryDocs.map(row => ({
        id: row.id,
        role: classifyDirectoryDocument(row.id, row.doc),
      }))
    : [];
  const versionRecords: DirectoryRecordRef[] = [];
  const setupRecords: DirectoryRecordRef[] = [];
  const extraDirectoryTypedRecords: DirectoryRecordRef[] = [];
  const hardBlockers: string[] = [];
  const softBlockers: string[] = [];

  for (const document of documents) {
    if (document.role === 'unexpected') {
      softBlockers.push(
        `directory contains an unexpected document "${document.id}"`
      );
    }
  }

  for (const row of input.migrationDocs) {
    if (isMigrationVersionRecord(row.doc)) {
      const ref = {
        id: row.id,
        dbType: String(row.doc.dbType),
        dbName: row.doc.dbName,
      };
      if (
        ref.dbName === LEGACY_DIRECTORY_DB_NAME &&
        ref.dbType !== LEGACY_DIRECTORY_DB_TYPE
      ) {
        hardBlockers.push(
          `migrations version record "${ref.id}" says database "directory" is ${ref.dbType}, so it is not the retired directory database`
        );
        continue;
      }
      if (
        ref.dbType === LEGACY_DIRECTORY_DB_TYPE &&
        ref.dbName === LEGACY_DIRECTORY_DB_NAME
      ) {
        versionRecords.push(ref);
        continue;
      }
      if (ref.dbType === LEGACY_DIRECTORY_DB_TYPE) {
        extraDirectoryTypedRecords.push(ref);
        softBlockers.push(
          `migrations version record "${ref.id}" is DIRECTORY for "${ref.dbName}", which is not the directory database`
        );
      }
      continue;
    }

    const identity = readIdentity(row.doc);
    const isDirectorySetupId = row.id === LEGACY_DIRECTORY_SETUP_DOC_ID;
    const isDirectorySetup =
      isRecord(row.doc) &&
      row.doc.kind === SETUP_DOC_KIND &&
      identity?.dbType === LEGACY_DIRECTORY_DB_TYPE;
    if (!isDirectorySetupId && !isDirectorySetup) {
      continue;
    }
    const ref: DirectoryRecordRef = {
      id: row.id,
      dbType: identity?.dbType ?? LEGACY_DIRECTORY_DB_TYPE,
      dbName: identity?.dbName ?? LEGACY_DIRECTORY_DB_NAME,
    };
    if (ref.dbName !== LEGACY_DIRECTORY_DB_NAME) {
      extraDirectoryTypedRecords.push(ref);
      softBlockers.push(
        `migrations setup record "${ref.id}" is DIRECTORY for "${ref.dbName}", which is not the directory database`
      );
      continue;
    }
    setupRecords.push(ref);
  }

  return {
    databasePresent,
    documents,
    versionRecords,
    setupRecords,
    extraDirectoryTypedRecords,
    hardBlockers,
    softBlockers,
  };
}

export function directoryRemovalIsEmpty(plan: DirectoryRemovalPlan): boolean {
  return (
    !plan.databasePresent &&
    plan.versionRecords.length === 0 &&
    plan.setupRecords.length === 0 &&
    plan.extraDirectoryTypedRecords.length === 0
  );
}

const createPrompt = () =>
  readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

const ask = (rl: readline.Interface, question: string): Promise<string> =>
  new Promise(resolve => {
    rl.question(question, answer => resolve(answer.trim()));
  });

function openExistingDatabase(dbName: string): PouchDB.Database {
  const options: PouchDB.Configuration.RemoteDatabaseConfiguration = {
    skip_setup: true,
  };
  if (config.localCouchdbAuth !== undefined) {
    options.auth = config.localCouchdbAuth;
  }
  return new PouchDB(`${config.couchdbInternalUrl}/${dbName}`, options);
}

async function readAllDocuments(
  dbName: string
): Promise<Array<{id: string; doc: unknown}>> {
  const db = openExistingDatabase(dbName);
  try {
    const result = await db.allDocs({include_docs: true});
    return result.rows.map(row => ({id: row.id, doc: row.doc}));
  } finally {
    await db.close();
  }
}

function printPlan(plan: DirectoryRemovalPlan, couchUrl: string): void {
  console.log(`Couch server: ${couchUrl}`);
  console.log('');
  if (plan.databasePresent) {
    console.log(`Database "${LEGACY_DIRECTORY_DB_NAME}" is present.`);
    if (plan.documents.length === 0) {
      console.log('  It has no documents.');
    }
    for (const document of plan.documents) {
      console.log(`  document ${document.id} (${document.role})`);
    }
  } else {
    console.log(`Database "${LEGACY_DIRECTORY_DB_NAME}" is absent.`);
  }
  console.log('');
  console.log(
    `Migration version records to remove: ${plan.versionRecords.length}`
  );
  for (const record of plan.versionRecords) {
    console.log(`  ${record.id} (${record.dbType} ${record.dbName})`);
  }
  console.log(`Migration setup records to remove: ${plan.setupRecords.length}`);
  for (const record of plan.setupRecords) {
    console.log(`  ${record.id} (${record.dbType} ${record.dbName})`);
  }
  if (plan.extraDirectoryTypedRecords.length > 0) {
    console.log('');
    console.log(
      'DIRECTORY migration records for a different database name (left alone unless --force; their databases are not destroyed):'
    );
    for (const record of plan.extraDirectoryTypedRecords) {
      console.log(`  ${record.id} (${record.dbType} ${record.dbName})`);
    }
  }
  if (plan.hardBlockers.length > 0) {
    console.log('');
    console.log('Refusing to delete anything:');
    for (const blocker of plan.hardBlockers) {
      console.log(`  ${blocker}`);
    }
  }
  if (plan.softBlockers.length > 0) {
    console.log('');
    console.log('Needs --force:');
    for (const blocker of plan.softBlockers) {
      console.log(`  ${blocker}`);
    }
  }
  console.log('');
}

function showHelp(): void {
  console.log('Usage: pnpm run delete-directory-database [options]');
  console.log('');
  console.log('Options:');
  console.log('  --dry-run       Show what would be deleted and exit');
  console.log(
    '  --force         Continue when directory holds unexpected documents'
  );
  console.log(`  --yes --confirm='${DELETE_DIRECTORY_CONFIRMATION}'`);
  console.log('                  Delete without an interactive prompt');
  console.log('  -h, --help      Show this help');
}

type CliOptions = {
  dryRun: boolean;
  force: boolean;
  yes: boolean;
  confirm: string | undefined;
  help: boolean;
};

function parseArgs(argv: readonly string[]): CliOptions {
  const options: CliOptions = {
    dryRun: false,
    force: false,
    yes: false,
    confirm: undefined,
    help: false,
  };
  for (const arg of argv) {
    if (arg === '--dry-run') {
      options.dryRun = true;
    } else if (arg === '--force') {
      options.force = true;
    } else if (arg === '--yes') {
      options.yes = true;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg.startsWith('--confirm=')) {
      options.confirm = arg.slice('--confirm='.length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return options;
}

async function confirmDeletion(options: CliOptions): Promise<boolean> {
  if (options.yes) {
    if (options.confirm !== DELETE_DIRECTORY_CONFIRMATION) {
      console.error(
        `Refusing --yes without --confirm='${DELETE_DIRECTORY_CONFIRMATION}'.`
      );
      return false;
    }
    return true;
  }
  const rl = createPrompt();
  try {
    console.log(`To confirm, type exactly: ${DELETE_DIRECTORY_CONFIRMATION}`);
    const confirmation = await ask(rl, '> ');
    return confirmation === DELETE_DIRECTORY_CONFIRMATION;
  } finally {
    rl.close();
  }
}

async function removeMigrationDocs(ids: readonly string[]): Promise<void> {
  const store = getMigrationDbStore();
  for (const id of ids) {
    const current = await store.get(id).catch((error: unknown) => {
      if (
        isRecord(error) &&
        (error.status === 404 || error.name === 'not_found')
      ) {
        return undefined;
      }
      throw error;
    });
    if (!isRecord(current) || typeof current._rev !== 'string') {
      console.log(`  ${id} already absent`);
      continue;
    }
    await store.remove({_id: id, _rev: current._rev});
    console.log(`  removed ${id}`);
  }
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    showHelp();
    process.exit(0);
  }

  console.log('');
  console.log('Retired CouchDB "directory" database');
  console.log(
    'Stops the leftover database and its migrations records. people, projects, and survey databases stay.'
  );
  console.log(
    'Run this after deploying the build that no longer creates directory, with the API stopped.'
  );
  console.log('');

  const connection = await verifyCouchDBConnection();
  if (!connection.canReachServer) {
    console.error('Cannot reach CouchDB. Aborting.');
    console.error(connection.server_msg);
    process.exit(1);
  }

  const databaseNames = await listCouchDatabaseNames();
  const databasePresent = databaseNames.includes(LEGACY_DIRECTORY_DB_NAME);
  const migrationsPresent = databaseNames.includes(MIGRATIONS_DB_NAME);
  const directoryDocs = databasePresent
    ? await readAllDocuments(LEGACY_DIRECTORY_DB_NAME)
    : [];
  const migrationDocs = migrationsPresent
    ? await readAllDocuments(MIGRATIONS_DB_NAME)
    : [];
  const plan = planDirectoryRemoval({
    databaseNames,
    directoryDocs,
    migrationDocs,
  });
  printPlan(plan, config.couchdbInternalUrl);

  if (options.dryRun) {
    console.log('Dry run complete. Nothing was deleted.');
    process.exit(0);
  }
  if (plan.hardBlockers.length > 0) {
    process.exit(1);
  }
  if (plan.softBlockers.length > 0 && !options.force) {
    console.error('Aborting. Re-run with --force after reviewing the list.');
    process.exit(1);
  }
  if (directoryRemovalIsEmpty(plan)) {
    console.log('Nothing to delete.');
    process.exit(0);
  }
  if (!(await confirmDeletion(options))) {
    console.log('Confirmation did not match. Nothing was deleted.');
    process.exit(1);
  }

  if (plan.databasePresent) {
    console.log(`Destroying database ${LEGACY_DIRECTORY_DB_NAME}...`);
    await destroyCouchDatabase(LEGACY_DIRECTORY_DB_NAME);
    console.log('  destroyed');
  }

  const recordIds = [
    ...plan.versionRecords.map(record => record.id),
    ...plan.setupRecords.map(record => record.id),
    ...(options.force
      ? plan.extraDirectoryTypedRecords.map(record => record.id)
      : []),
  ];
  if (recordIds.length > 0) {
    console.log('Removing migration records...');
    await removeMigrationDocs(recordIds);
  }
  console.log('Done.');
}

export function isDirectExecution(
  argv1: string | undefined = process.argv[1]
): boolean {
  return argv1 !== undefined && /deleteDirectoryDatabase(\.ts)?$/.test(argv1);
}

if (isDirectExecution()) {
  main().catch((error: unknown) => {
    console.error('deleteDirectoryDatabase failed:', error);
    process.exit(1);
  });
}
