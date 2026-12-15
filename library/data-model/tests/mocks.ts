// SPDX-License-Identifier: Apache-2.0
require('../../../scripts/pouchdb-vm-cache.cjs').installPouchdbVmCache();
import PouchDB from 'pouchdb';
import PouchDBFind from 'pouchdb-find';
PouchDB.plugin(PouchDBFind);
PouchDB.plugin(require('pouchdb-adapter-memory')); // enable memory adapter for testing

import {DBCallbackObject, getDataDB} from '../src';
import {
  couchInitialiser,
  generateFAIMSDataID,
  initDataDB,
  upsertFAIMSData,
} from '../src/data_storage';
import {DatabaseInterface, ProjectID, UiSpecModel, Record} from '../src/types';

const databaseList: Record<string, PouchDB.Database> = {};
const initializedDBs = new Set<string>();

const getDatabase = (databaseName: string) => {
  if (databaseList[databaseName] === undefined) {
    const db = new PouchDB(databaseName, {adapter: 'memory'});
    databaseList[databaseName] = db;
  }
  return databaseList[databaseName];
};

const mockGetDataDB = async (project_id: ProjectID) => {
  const databaseName = 'data-' + project_id;
  const db = getDatabase(databaseName);
  if (!initializedDBs.has(databaseName)) {
    const config = initDataDB({
      projectId: project_id,
    });
    await couchInitialiser({
      db,
      content: config,
      config: {forceWrite: true, applyPermissions: false},
    });
    initializedDBs.add(databaseName);
  }
  return db;
};

const mockShouldDisplayRecord = async () => {
  return true;
};

export const cleanDataDBS = async () => {
  const entries = Object.entries(databaseList);
  for (const [name] of entries) {
    delete databaseList[name];
    initializedDBs.delete(name);
  }
  await Promise.all(
    entries.map(async ([, db]) => {
      if (db !== undefined) {
        try {
          await (db as unknown as DatabaseInterface).destroy();
        } catch (err) {
          console.error(err);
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

export const sampleUiSpecForViewId = ({
  viewId,
  hridFieldId = undefined,
}: {
  viewId: string;
  hridFieldId?: 'age' | 'name';
}): UiSpecModel => {
  return {
    fields: {
      name: {
        exportName: 'name',
        'component-namespace': 'formik-material-ui',
        'component-name': 'TextField',
        'type-returned': 'faims-core::String',
        'component-parameters': {
          label: 'name',
          fullWidth: true,
          helperText: '',
          variant: 'outlined',
          required: false,
          InputProps: {
            type: 'text',
          },
          name: 'name',
        },
        validationSchema: [['yup.string']],
        initialValue: '',
        meta: {
          annotation: {
            include: false,
            label: 'annotation',
          },
          uncertainty: {
            include: false,
            label: 'uncertainty',
          },
        },
        condition: null,
        persistent: false,
      },
      age: {
        exportName: 'age',
        'component-namespace': 'formik-material-ui',
        'component-name': 'TextField',
        'type-returned': 'faims-core::Integer',
        'component-parameters': {
          label: 'age',
          fullWidth: true,
          helperText: '',
          variant: 'outlined',
          required: false,
          InputProps: {
            type: 'number',
          },
          name: 'age',
        },
        validationSchema: [['yup.number']],
        initialValue: '',
        meta: {
          annotation: {
            include: false,
            label: 'annotation',
          },
          uncertainty: {
            include: false,
            label: 'uncertainty',
          },
        },
        condition: null,
        persistent: false,
      },
    },
    views: {
      [`TEST-${viewId}`]: {
        label: 'TEST',
        fields: ['name', 'age'],
      },
    },
    viewsets: {
      TEST: {
        label: 'TEST',
        views: [`TEST-${viewId}`],
        // Include HRID field if specified
        ...(hridFieldId ? {hridField: hridFieldId} : {}),
      },
    },
    visible_types: ['TEST'],
  };
};

export const createRecord = async (
  project_id: string,
  viewID: string,
  data: {name: string; age: number}
) => {
  const dataDb = await getDataDB(project_id);
  const userID = 'user';
  const doc: Record = {
    project_id: project_id,
    record_id: generateFAIMSDataID(),
    revision_id: null,
    type: viewID,
    data: data,
    created_by: userID,
    updated_by: userID,
    created: new Date(),
    updated: new Date(),
    annotations: {},
    field_types: {
      name: 'faims::string',
      age: 'faims::integer',
    },
    relationship: undefined,
    deleted: false,
  };

  return await upsertFAIMSData({dataDb, record: doc});
};

export const createNRecords = async (
  project_id: string,
  viewId: string,
  n: number
): Promise<UiSpecModel> => {
  if (n > 0) {
    // Ensure the DB and its design docs are initialized once before batching.
    await getDataDB(project_id);
    const BATCH = 50;
    for (let start = 0; start < n; start += BATCH) {
      const end = Math.min(start + BATCH, n);
      const promises: Promise<unknown>[] = [];
      for (let i = start; i < end; i++) {
        promises.push(
          createRecord(project_id, viewId, {name: `Bob ${i}`, age: i})
        );
      }
      await Promise.all(promises);
    }
  }
  return sampleUiSpecForViewId({viewId});
};
