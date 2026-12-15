// SPDX-License-Identifier: Apache-2.0
import {describe, expect, it} from 'vitest';
import {
  classifyDirectoryDocument,
  directoryRemovalIsEmpty,
  isLegacyDirectoryDefaultDocument,
  LEGACY_DIRECTORY_DB_NAME,
  planDirectoryRemoval,
} from '../scripts/deleteDirectoryDatabase';

const legacyDefault = {
  _id: 'default',
  name: 'Local FAIMS Server',
  description: 'Local development server instance',
  people_db: {db_name: 'people'},
  projects_db: {db_name: 'projects'},
  conductor_url: 'http://localhost:8080',
};

const versionRecord = (
  id: string,
  dbType: string,
  dbName: string
): {id: string; doc: unknown} => ({
  id,
  doc: {
    _id: id,
    kind: 'db-version',
    dbType,
    dbName,
    version: 1,
    status: 'healthy',
    migrationLog: [],
  },
});

describe('deleteDirectoryDatabase plan', () => {
  it('recognises the historical default document', () => {
    expect(isLegacyDirectoryDefaultDocument(legacyDefault)).toBe(true);
    expect(classifyDirectoryDocument('default', legacyDefault)).toBe('default');
    expect(classifyDirectoryDocument('_design/permissions', {})).toBe('design');
    expect(classifyDirectoryDocument('default', {name: 'only a name'})).toBe(
      'unexpected'
    );
    expect(classifyDirectoryDocument('project-1', {name: 'survey'})).toBe(
      'unexpected'
    );
  });

  it('plans removal of the directory database and its own migration records', () => {
    const plan = planDirectoryRemoval({
      databaseNames: ['people', 'projects', LEGACY_DIRECTORY_DB_NAME],
      directoryDocs: [
        {id: 'default', doc: legacyDefault},
        {id: '_design/permissions', doc: {_id: '_design/permissions'}},
      ],
      migrationDocs: [
        versionRecord('version-directory', 'DIRECTORY', 'directory'),
        versionRecord('version-people', 'PEOPLE', 'people'),
        {
          id: 'db-setup::DIRECTORY::directory',
          doc: {
            _id: 'db-setup::DIRECTORY::directory',
            kind: 'db-setup',
            dbType: 'DIRECTORY',
            dbName: 'directory',
          },
        },
      ],
    });

    expect(plan.databasePresent).toBe(true);
    expect(plan.hardBlockers).toEqual([]);
    expect(plan.softBlockers).toEqual([]);
    expect(plan.versionRecords.map(record => record.id)).toEqual([
      'version-directory',
    ]);
    expect(plan.setupRecords.map(record => record.id)).toEqual([
      'db-setup::DIRECTORY::directory',
    ]);
    expect(directoryRemovalIsEmpty(plan)).toBe(false);
  });

  it('refuses a database named directory that migrations record as another type', () => {
    const plan = planDirectoryRemoval({
      databaseNames: ['directory'],
      directoryDocs: [{id: 'default', doc: legacyDefault}],
      migrationDocs: [versionRecord('version-data', 'DATA', 'directory')],
    });

    expect(plan.hardBlockers.length).toBeGreaterThan(0);
    expect(plan.versionRecords).toEqual([]);
  });

  it('flags unexpected documents and DIRECTORY records for other database names', () => {
    const plan = planDirectoryRemoval({
      databaseNames: ['directory'],
      directoryDocs: [{id: 'notes', doc: {text: 'keep me'}}],
      migrationDocs: [versionRecord('version-other', 'DIRECTORY', 'other')],
    });

    expect(plan.hardBlockers).toEqual([]);
    expect(plan.softBlockers.length).toBe(2);
    expect(plan.extraDirectoryTypedRecords.map(record => record.id)).toEqual([
      'version-other',
    ]);
  });

  it('is empty when the database and its records are already gone', () => {
    const plan = planDirectoryRemoval({
      databaseNames: ['people', 'projects'],
      directoryDocs: [{id: 'default', doc: legacyDefault}],
      migrationDocs: [versionRecord('version-people', 'PEOPLE', 'people')],
    });

    expect(plan.databasePresent).toBe(false);
    expect(plan.documents).toEqual([]);
    expect(directoryRemovalIsEmpty(plan)).toBe(true);
  });
});
