// SPDX-License-Identifier: Apache-2.0
import PouchDB from 'pouchdb';
import PouchDBFind from 'pouchdb-find';
import {compileUiSpecConditionals} from '@faims3/data-model';
import {
  CompiledNotebookUiSpec,
  DatabaseInterface,
  DataDocument,
  DataEngine,
} from '../src';

PouchDB.plugin(PouchDBFind);
PouchDB.plugin(require('pouchdb-adapter-memory'));

const field = (typeReturned: string, componentName = 'TextField') => ({
  'component-namespace': 'faims-custom',
  'component-name': componentName,
  'type-returned': typeReturned,
  'component-parameters': {},
});

const makeSpec = (): CompiledNotebookUiSpec => {
  const spec: any = {
    viewsets: {
      Plot: {views: ['Plot-view'], label: 'Plot'},
      Site: {views: ['Site-view'], label: 'Site'},
    },
    views: {
      'Plot-view': {fields: ['Width', 'Height', 'Area'], label: 'Plot'},
      'Site-view': {fields: ['Site-Name'], label: 'Site'},
    },
    fields: {
      Width: field('faims-core::Number'),
      Height: field('faims-core::Number'),
      Area: {
        ...field('faims-core::Number', 'ComputedNumber'),
        'component-parameters': {expression: '{Width} * {Height}'},
      },
      'Site-Name': field('faims-core::String'),
    },
    visible_types: ['Plot', 'Site'],
  };
  compileUiSpecConditionals(spec);
  return spec as CompiledNotebookUiSpec;
};

describe('updateRecordField', () => {
  let db: DatabaseInterface<DataDocument>;
  let engine: DataEngine;

  beforeEach(() => {
    db = new PouchDB('test-update-record-field-db', {
      adapter: 'memory',
    }) as DatabaseInterface<DataDocument>;
    engine = new DataEngine({dataDb: db, uiSpec: makeSpec()});
  });

  afterEach(async () => {
    await db.destroy();
  });

  // A saved plot, 2 x 3, with its Area stored as 6.
  const createPlot = async () => {
    const created = await engine.form.createRecord({
      formId: 'Plot',
      createdBy: 'user-1',
    });
    await engine.form.updateRevision({
      revisionId: created.revision._id,
      recordId: created.record._id,
      update: {Width: {data: 2}, Height: {data: 3}, Area: {data: 6}},
      mode: 'new',
      updatedBy: 'user-1',
    });
    return created;
  };

  const writeWidth = (recordId: string) =>
    engine.form.updateRecordField({
      recordId,
      fieldId: 'Width',
      value: 5,
      updatedBy: 'user-2',
    });

  test('writes the field and keeps the others', async () => {
    const {record} = await createPlot();
    await writeWidth(record._id);
    const formData = await engine.form.getExistingFormData({
      recordId: record._id,
    });
    expect(formData.data.Width.data).toBe(5);
    expect(formData.data.Height.data).toBe(3);
  });

  test('adds one revision on top of the head', async () => {
    const {record, revision} = await createPlot();
    const written = await writeWidth(record._id);
    expect(written.parents).toEqual([revision._id]);
    expect(written.created_by).toBe('user-2');
    expect((await engine.core.getRecord(record._id)).heads).toEqual([
      written._id,
    ]);
  });

  test('leaves the computed value stored and resolves it on read', async () => {
    const {record} = await createPlot();
    await writeWidth(record._id);
    const stored = await engine.hydrated.getHydratedRecord({
      recordId: record._id,
    });
    expect(stored.data.Area.data).toBe(6);
    const formData = await engine.form.getExistingFormData({
      recordId: record._id,
    });
    expect(formData.data.Area.data).toBe(15);
  });

  test('rejects a field outside the form and writes nothing', async () => {
    const {record, revision} = await createPlot();
    await expect(
      engine.form.updateRecordField({
        recordId: record._id,
        fieldId: 'Site-Name',
        value: 'North',
        updatedBy: 'user-2',
      })
    ).rejects.toThrow('Field "Site-Name" is not in form "Plot"');
    expect((await engine.core.getRecord(record._id)).heads).toEqual([
      revision._id,
    ]);
  });

  test('rejects a deleted record', async () => {
    const {record, revision} = await createPlot();
    await engine.form.deleteRecord({
      recordId: record._id,
      baseRevisionId: revision._id,
      userId: 'user-1',
    });
    await expect(writeWidth(record._id)).rejects.toThrow();
  });
});
