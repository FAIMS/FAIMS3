// SPDX-License-Identifier: Apache-2.0
import {DerivedReadEngine, resolveAggregateRecords, UiSpecModel} from '../src';

const field = (
  componentName: string,
  parameters: Record<string, unknown> = {}
) => ({
  'component-namespace': 'faims-custom',
  'component-name': componentName,
  'type-returned': 'faims-core::Number',
  'component-parameters': parameters,
});

const aggregateOver = (relationFieldId: string, childFieldId: string) =>
  field('AggregateField', {relationFieldId, childFieldId, aggregate: 'mean'});

// TEST holds READING children and links OFFSET records. Photos is a relation
// no aggregate reads.
const uiSpec = {
  fields: {
    Readings: field('RelatedRecordSelector', {
      related_type: 'READING',
      relation_type: 'faims-core::Child',
      multiple: true,
    }),
    Offsets: field('RelatedRecordSelector', {
      related_type: 'OFFSET',
      relation_type: 'faims-core::Linked',
    }),
    Photos: field('RelatedRecordSelector', {
      related_type: 'PHOTO',
      relation_type: 'faims-core::Linked',
      multiple: true,
    }),
    'Mean-Depth': aggregateOver('Readings', 'Depth'),
    'Max-Depth': aggregateOver('Readings', 'Depth'),
    'Mean-Offset': aggregateOver('Offsets', 'Offset'),
    'Orphan-Aggregate': aggregateOver('Mean-Depth', 'Depth'),
  },
  views: {
    'TEST-v1': {
      label: 'Test',
      fields: [
        'Readings',
        'Offsets',
        'Photos',
        'Mean-Depth',
        'Max-Depth',
        'Mean-Offset',
        'Orphan-Aggregate',
      ],
    },
    'READING-v1': {label: 'Reading', fields: []},
  },
  viewsets: {
    TEST: {label: 'Test', views: ['TEST-v1']},
    READING: {label: 'Reading', views: ['READING-v1']},
  },
  visible_types: ['TEST', 'READING'],
} as unknown as UiSpecModel;

type StubRecord = {
  formId: string;
  data: Record<string, {data: unknown}>;
  context?: {revision: {deleted?: boolean}};
};

const makeEngine = (records: Record<string, StubRecord>) => {
  const getExistingFormData = jest.fn(
    async ({recordId}: {recordId: string}) => {
      const record = records[recordId];
      if (!record) throw new Error('not found');
      return record;
    }
  );
  return {
    engine: {
      uiSpec,
      form: {getExistingFormData},
    } as unknown as DerivedReadEngine,
    getExistingFormData,
  };
};

const reading = (depth: unknown, deleted = false): StubRecord => ({
  formId: 'READING',
  data: {Depth: {data: depth}},
  context: {revision: {deleted}},
});
const linkTo = (record_id: string) => ({
  record_id,
  project_id: 'p',
  relation_type_vocabPair: ['has child', 'is child of'],
});

const records = {m1: reading(12), m2: reading(10), m3: reading(14)};

describe('resolveAggregateRecords', () => {
  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('returns unwrapped values in link order, keyed by the relation field', async () => {
    const {engine} = makeEngine(records);
    const resolved = await resolveAggregateRecords({
      engine,
      values: {Readings: [linkTo('m1'), linkTo('m2'), linkTo('m3')]},
      formId: 'TEST',
    });
    expect(resolved).toEqual({
      Readings: [{Depth: 12}, {Depth: 10}, {Depth: 14}],
      Offsets: [],
    });
  });

  it('reads a relation once however many aggregates share it', async () => {
    const {engine, getExistingFormData} = makeEngine(records);
    await resolveAggregateRecords({
      engine,
      values: {Readings: [linkTo('m1'), linkTo('m2')]},
      formId: 'TEST',
    });
    expect(getExistingFormData).toHaveBeenCalledTimes(2);
  });

  it('reads a Linked relation holding a single (non-array) link', async () => {
    const {engine} = makeEngine({
      c1: {formId: 'OFFSET', data: {Offset: {data: 42}}},
    });
    const resolved = await resolveAggregateRecords({
      engine,
      values: {Offsets: linkTo('c1')},
      formId: 'TEST',
    });
    expect(resolved.Offsets).toEqual([{Offset: 42}]);
  });

  it('leaves out deleted records and records of another form', async () => {
    const {engine} = makeEngine({
      ...records,
      gone: reading(99, true),
      other: {formId: 'OFFSET', data: {Depth: {data: 99}}},
    });
    const resolved = await resolveAggregateRecords({
      engine,
      values: {Readings: [linkTo('m1'), linkTo('gone'), linkTo('other')]},
      formId: 'TEST',
    });
    expect(resolved.Readings).toEqual([{Depth: 12}]);
  });

  it('reads a repeated link once', async () => {
    const {engine} = makeEngine(records);
    const resolved = await resolveAggregateRecords({
      engine,
      values: {Readings: [linkTo('m1'), linkTo('m1')]},
      formId: 'TEST',
    });
    expect(resolved.Readings).toEqual([{Depth: 12}]);
  });

  it('gives no entry for a relation with an unreadable record', async () => {
    const {engine} = makeEngine(records);
    const resolved = await resolveAggregateRecords({
      engine,
      values: {Readings: [linkTo('m1'), linkTo('missing')]},
      formId: 'TEST',
    });
    expect(resolved).toEqual({Offsets: []});
  });

  it('passes the depth and cache to each linked read', async () => {
    const {engine, getExistingFormData} = makeEngine(records);
    const derivedCache = new Map();
    await resolveAggregateRecords({
      engine,
      values: {Readings: [linkTo('m1')]},
      formId: 'TEST',
      derivedDepth: 3,
      derivedCache,
    });
    expect(getExistingFormData).toHaveBeenCalledWith({
      recordId: 'm1',
      derivedDepth: 3,
      derivedCache,
    });
  });

  it('reads nothing for a form with no aggregate fields', async () => {
    const {engine, getExistingFormData} = makeEngine(records);
    expect(
      await resolveAggregateRecords({engine, values: {}, formId: 'READING'})
    ).toEqual({});
    expect(getExistingFormData).not.toHaveBeenCalled();
  });
});
