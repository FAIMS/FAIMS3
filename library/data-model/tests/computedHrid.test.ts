// SPDX-License-Identifier: Apache-2.0
/**
 * A record's HRID when its HRID field is a computed field: the HRID follows
 * the value resolved on read, not the stored one.
 */
import {
  compileUiSpecConditionals,
  CompiledNotebookUiSpec,
  DataEngine,
} from '../src';
import {
  createSamplerEngine,
  createSamplerRecord,
  deleteSamplerRecord,
  SAMPLER_PROJECT,
  setSamplerValues,
  singleLinkTo,
} from './computedSamplerTestSupport';

const PAIR: [string, string] = ['belongs to', 'holds'];

const textField = (name: string) => ({
  'component-namespace': 'faims-custom',
  'component-name': 'TextField',
  'type-returned': 'faims-core::String',
  'component-parameters': {name, label: name},
});

// An Item links one Base; the Item's HRID is the Base's name.
const makeSpec = (): CompiledNotebookUiSpec => {
  const spec: any = {
    fields: {
      'Base-Name': textField('Base-Name'),
      'Item-Base': {
        'component-namespace': 'faims-custom',
        'component-name': 'RelatedRecordSelector',
        'type-returned': 'faims-core::Relationship',
        'component-parameters': {
          name: 'Item-Base',
          label: 'Item-Base',
          related_type: 'Base',
          relation_type: 'faims-core::Linked',
          relation_linked_vocabPair: PAIR,
          multiple: false,
        },
      },
      'Item-Title': {
        'component-namespace': 'faims-custom',
        'component-name': 'ComputedText',
        'type-returned': 'faims-core::String',
        'component-parameters': {
          name: 'Item-Title',
          label: 'Item-Title',
          expression: '{Item-Base.Base-Name}',
        },
      },
    },
    views: {
      'Base-view': {label: 'Base', fields: ['Base-Name']},
      'Item-view': {label: 'Item', fields: ['Item-Base', 'Item-Title']},
    },
    viewsets: {
      Base: {label: 'Base', views: ['Base-view']},
      Item: {label: 'Item', views: ['Item-view'], hridField: 'Item-Title'},
    },
    visible_types: ['Base', 'Item'],
  };
  compileUiSpecConditionals(spec);
  return spec as CompiledNotebookUiSpec;
};

describe('HRID from a computed field', () => {
  let engine: DataEngine;
  let baseId: string;
  let itemId: string;

  const readHrid = async () =>
    (await engine.form.getExistingFormData({recordId: itemId})).context.hrid;
  const listHrid = async () =>
    (
      await engine.form.listHydratedRecords({
        projectId: SAMPLER_PROJECT,
        formId: 'Item',
      })
    ).records.find(row => row.recordId === itemId)?.context.hrid;

  beforeAll(async () => {
    const {db} = await createSamplerEngine('computed-hrid');
    engine = new DataEngine({dataDb: db, uiSpec: makeSpec()});
    baseId = await createSamplerRecord(engine, 'Base', {'Base-Name': 'Alpha'});
    itemId = await createSamplerRecord(engine, 'Item', {
      'Item-Base': singleLinkTo(baseId, PAIR),
      'Item-Title': 'Alpha',
    });
  });

  test('the stored HRID stands while nothing has changed', async () => {
    expect(await readHrid()).toBe('Alpha');
  });

  test('the HRID follows the linked record on a single read and a list', async () => {
    await setSamplerValues(engine, baseId, {'Base-Name': 'Beta'});
    expect(await readHrid()).toBe('Beta');
    expect(await listHrid()).toBe('Beta');
  });

  test('a blank HRID field falls back to the record ID', async () => {
    await deleteSamplerRecord(engine, baseId);
    expect(await readHrid()).toBe(itemId);
    expect(await listHrid()).toBe(itemId);
  });
});
