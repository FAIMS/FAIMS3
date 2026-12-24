// SPDX-License-Identifier: Apache-2.0
/**
 * Aggregate fields resolved on read through the engine: a Site's aggregates
 * follow its Reading children without the Site being saved again.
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
  readValue,
  SAMPLER_PROJECT,
  SAMPLER_USER,
  setSamplerValues,
} from './computedSamplerTestSupport';

const field = (
  componentName: string,
  typeReturned: string,
  parameters: Record<string, unknown> = {}
) => ({
  'component-namespace': 'faims-custom',
  'component-name': componentName,
  'type-returned': typeReturned,
  'component-parameters': {name: 'field', label: 'Field', ...parameters},
});
const number = () => field('TextField', 'faims-core::Number');
const computed = (expression: string) =>
  field('ComputedNumber', 'faims-core::Number', {expression});

// A Site holds Reading children. Each Reading scales its depth by a value
// computed on the Site, and the Site aggregates the scaled depths.
const makeSpec = (): CompiledNotebookUiSpec => {
  const spec: any = {
    fields: {
      Factor: number(),
      Doubled: computed('{Factor} * 2'),
      Readings: field('RelatedRecordSelector', 'faims-core::Relationship', {
        related_type: 'Reading',
        relation_type: 'faims-core::Child',
        relation_linked_vocabPair: ['has child', 'is child of'],
        multiple: true,
      }),
      Mean: field('AggregateField', 'faims-core::Number', {
        relationFieldId: 'Readings',
        childFieldId: 'Scaled',
        aggregate: 'mean',
      }),
      'Mean-Plus-One': computed('{Mean} + 1'),
      Depth: number(),
      Scaled: computed('{Depth} * {_PARENT.Doubled}'),
      'Site-Mean': computed('{_PARENT.Mean}'),
    },
    views: {
      'Site-view': {
        label: 'Site',
        fields: ['Factor', 'Doubled', 'Readings', 'Mean', 'Mean-Plus-One'],
      },
      'Reading-view': {
        label: 'Reading',
        fields: ['Depth', 'Scaled', 'Site-Mean'],
      },
    },
    viewsets: {
      Site: {label: 'Site', views: ['Site-view']},
      Reading: {label: 'Reading', views: ['Reading-view']},
    },
    visible_types: ['Site', 'Reading'],
  };
  compileUiSpecConditionals(spec);
  return spec as CompiledNotebookUiSpec;
};

describe('aggregate fields on read', () => {
  let engine: DataEngine;
  let siteId: string;
  let readingIds: string[];
  let suite = 0;

  beforeEach(async () => {
    const {db} = await createSamplerEngine(`aggregate-on-read-${suite++}`);
    engine = new DataEngine({dataDb: db, uiSpec: makeSpec()});

    // Factor 1 gives Doubled 2, so depths 1, 2 and 3 scale to 2, 4 and 6.
    siteId = await createSamplerRecord(engine, 'Site', {Factor: 1});
    readingIds = [];
    let links: unknown = undefined;
    for (const depth of [1, 2, 3]) {
      const {record, linked} = await engine.form.createRelatedRecord({
        parentRecordId: siteId,
        parentFieldId: 'Readings',
        createdBy: SAMPLER_USER,
        parentFieldValue: links,
      });
      await setSamplerValues(engine, record._id, {Depth: depth});
      readingIds.push(record._id);
      links = linked;
    }
    // The Site is saved once with its links and stale derived values.
    await setSamplerValues(engine, siteId, {
      Readings: links,
      Mean: 99,
      'Mean-Plus-One': 999,
    });
  });

  test('a read aggregates the current values of the linked records', async () => {
    expect(await readValue(engine, siteId, 'Mean')).toBe(4);
  });

  test('a computed field reads the aggregate of the same read', async () => {
    expect(await readValue(engine, siteId, 'Mean-Plus-One')).toBe(5);
  });

  test('the stored value is left untouched', async () => {
    await readValue(engine, siteId, 'Mean');
    const stored = await engine.hydrated.getHydratedRecord({recordId: siteId});
    expect(stored.data.Mean.data).toBe(99);
  });

  test('an edit to a linked record shows without saving the parent', async () => {
    await setSamplerValues(engine, readingIds[2], {Depth: 9});
    // Scaled depths 2, 4 and 18.
    expect(await readValue(engine, siteId, 'Mean')).toBe(8);
  });

  test('an edit to an input of the linked records shows in the aggregate', async () => {
    await setSamplerValues(engine, siteId, {Factor: 5});
    // Doubled is 10, so the scaled depths are 10, 20 and 30.
    expect(await readValue(engine, siteId, 'Mean')).toBe(20);
  });

  test('a deleted linked record leaves the aggregate', async () => {
    await deleteSamplerRecord(engine, readingIds[2]);
    expect(await readValue(engine, siteId, 'Mean')).toBe(3);
  });

  test('a child reads the current aggregate of its parent', async () => {
    expect(await readValue(engine, readingIds[0], 'Site-Mean')).toBe(4);
  });

  test('children that read the parent do not repeat the aggregate', async () => {
    const hydrations = jest.spyOn(engine.hydrated, 'getHydratedRecord');
    await readValue(engine, siteId, 'Mean');
    // The Site, each Reading, and the Site once more for the Readings.
    expect(hydrations).toHaveBeenCalledTimes(readingIds.length + 2);
  });

  test('a list read resolves the aggregate of each row', async () => {
    const {records} = await engine.form.listHydratedRecords({
      projectId: SAMPLER_PROJECT,
      formId: 'Site',
    });
    expect(records.map(record => record.data.Mean?.data)).toEqual([4]);
    expect(records[0].data['Mean-Plus-One']?.data).toBe(5);
  });
});
