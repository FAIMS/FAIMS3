// SPDX-License-Identifier: Apache-2.0
import {
  AGGREGATE_PARAMETER_DEFAULTS,
  AggregateParametersSchema,
  aggregateValues,
  evaluateAggregate,
  recomputeAggregateFields,
  settledValue,
  toOrderKey,
  UiSpecModel,
  ValuesObject,
} from '../src';

const field = (
  componentName: string,
  parameters: Record<string, unknown> = {}
) => ({
  'component-namespace': 'faims-custom',
  'component-name': componentName,
  'type-returned': 'faims-core::Number',
  'component-parameters': {label: '', ...parameters},
});

const relation = (target: string, relationType: string) =>
  field('RelatedRecordSelector', {
    related_type: target,
    relation_type: relationType,
    multiple: true,
  });

const settledParameters = {
  relationFieldId: 'Readings',
  childFieldId: 'Depth',
  orderByFieldId: 'Taken-At',
  toleranceFieldId: 'Tolerance',
  minimumOrderGap: 240,
  aggregate: 'settled',
};

// TEST holds READING children.
const uiSpec = {
  fields: {
    'Plain-Number': field('NumberField'),
    Readings: relation('READING', 'faims-core::Child'),
    Tolerance: field('NumberField', {label: 'Settling tolerance'}),
    'Unlabelled-Tolerance': field('NumberField'),
    'Mean-Depth': field('AggregateField', {
      relationFieldId: 'Readings',
      childFieldId: 'Depth',
      aggregate: 'mean',
    }),
    'Settled-Depth': field('AggregateField', settledParameters),
    // Names a field that is not a relation.
    'Orphan-Aggregate': field('AggregateField', {
      relationFieldId: 'Plain-Number',
      childFieldId: 'Depth',
      aggregate: 'mean',
    }),
    // Names a function that does not exist.
    'Broken-Aggregate': field('AggregateField', {
      relationFieldId: 'Readings',
      childFieldId: 'Depth',
      aggregate: 'median',
    }),
    'Unset-Child-Aggregate': field('AggregateField', {
      relationFieldId: 'Readings',
      childFieldId: '',
      aggregate: 'mean',
    }),
    Depth: field('NumberField'),
    'Taken-At': field('DateTimePicker'),
  },
  views: {
    'TEST-v1': {
      label: 'Test',
      fields: [
        'Plain-Number',
        'Readings',
        'Tolerance',
        'Unlabelled-Tolerance',
        'Mean-Depth',
        'Settled-Depth',
        'Orphan-Aggregate',
        'Broken-Aggregate',
        'Unset-Child-Aggregate',
      ],
    },
    'READING-v1': {label: 'Reading', fields: ['Depth', 'Taken-At']},
  },
  viewsets: {
    TEST: {label: 'Test', views: ['TEST-v1']},
    READING: {label: 'Reading', views: ['READING-v1']},
  },
  visible_types: ['TEST', 'READING'],
} as unknown as UiSpecModel;

const parse = (parameters: Record<string, unknown>) =>
  AggregateParametersSchema.parse(parameters);

const evaluate = (
  parameters: Record<string, unknown>,
  records: ValuesObject[] | undefined,
  values: ValuesObject = {}
) =>
  evaluateAggregate({
    parameters: parse({
      relationFieldId: 'Readings',
      childFieldId: 'Depth',
      ...parameters,
    }),
    records,
    values,
    uiSpecification: uiSpec,
  });

describe('AggregateParametersSchema', () => {
  it('accepts the defaults a new field starts with', () => {
    expect(
      AggregateParametersSchema.parse(AGGREGATE_PARAMETER_DEFAULTS)
    ).toEqual({relationFieldId: '', childFieldId: '', aggregate: 'mean'});
  });

  it('reads an empty optional field ID as not chosen', () => {
    const parsed = parse({...settledParameters, orderByFieldId: ''});
    expect(parsed.orderByFieldId).toBeUndefined();
  });

  it('rejects an unknown function', () => {
    expect(
      AggregateParametersSchema.safeParse({
        relationFieldId: 'Readings',
        childFieldId: 'Depth',
        aggregate: 'median',
      }).success
    ).toBe(false);
  });
});

describe('aggregateValues', () => {
  const values = [12, 10, 14];

  it.each([
    ['mean', 12],
    ['min', 10],
    ['max', 14],
    ['sum', 36],
    ['first', 12],
    ['last', 14],
    ['count', 3],
  ] as const)('%s', (aggregate, expected) => {
    expect(aggregateValues({values, aggregate})).toBe(expected);
  });

  it('is null with no values, except count', () => {
    expect(aggregateValues({values: [], aggregate: 'mean'})).toBeNull();
    expect(aggregateValues({values: [], aggregate: 'last'})).toBeNull();
    expect(aggregateValues({values: [], aggregate: 'count'})).toBe(0);
  });
});

describe('toOrderKey', () => {
  it('orders a number by itself', () => {
    expect(toOrderKey(12.5)).toBe(12.5);
    expect(toOrderKey('12.5')).toBe(12.5);
  });

  it('orders a datetime in minutes', () => {
    const noon = toOrderKey('2026-01-01T12:00:00Z');
    const twoPast = toOrderKey('2026-01-01T12:02:00Z');
    expect(twoPast! - noon!).toBe(2);
  });

  it('has no key for a value that is neither', () => {
    expect(toOrderKey('about lunchtime')).toBeNull();
    expect(toOrderKey('')).toBeNull();
    expect(toOrderKey(null)).toBeNull();
  });
});

describe('settledValue', () => {
  const at = (order: number, value: number) => ({order, value});

  it('gives the first value within the tolerance of the one before it', () => {
    expect(
      settledValue({
        ordered: [at(0, 200), at(4, 199.9), at(8, 199.85)],
        tolerance: 0.2,
        minimumGap: 4,
      })
    ).toBe(199.9);
  });

  it('does not settle on a pair closer together than the gap', () => {
    expect(
      settledValue({
        ordered: [at(0, 200), at(0.1, 200)],
        tolerance: 0.2,
        minimumGap: 4,
      })
    ).toBeNull();
  });

  it('keeps looking after a pair that is too close', () => {
    expect(
      settledValue({
        ordered: [at(0, 200), at(0.1, 200), at(5, 199.9)],
        tolerance: 0.2,
        minimumGap: 4,
      })
    ).toBe(199.9);
  });

  it('keeps the result when a later value drifts out', () => {
    expect(
      settledValue({
        ordered: [at(0, 200), at(4, 199.9), at(8, 198)],
        tolerance: 0.2,
        minimumGap: 4,
      })
    ).toBe(199.9);
  });

  it('is null for a single value', () => {
    expect(
      settledValue({ordered: [at(0, 200)], tolerance: 0.2, minimumGap: 4})
    ).toBeNull();
  });

  it('needs an unchanged value when the tolerance is zero', () => {
    const ordered = [at(0, 200), at(4, 199.9), at(8, 199.9)];
    expect(settledValue({ordered, tolerance: 0, minimumGap: 4})).toBe(199.9);
  });

  it('skips a value with no ordering key', () => {
    expect(
      settledValue({
        ordered: [{value: 200}, at(8, 199.95)],
        tolerance: 0.2,
        minimumGap: 4,
      })
    ).toBeNull();
  });

  it('compares across the gap when readings are closer together than it', () => {
    // Constant from 2, so the first pair four apart that agrees is (2, 6).
    const readings = [
      at(0, 210),
      at(1, 205),
      at(2, 199.8),
      at(3, 199.8),
      at(4, 199.8),
      at(5, 199.8),
      at(6, 199.8),
    ];
    expect(
      settledValue({ordered: readings, tolerance: 0.2, minimumGap: 4})
    ).toBe(199.8);
  });

  it('keeps a settled value when a reading lands between the pair', () => {
    const withOneBetween = [at(0, 200), at(2, 199.95), at(4, 199.9)];
    expect(
      settledValue({ordered: withOneBetween, tolerance: 0.2, minimumGap: 4})
    ).toBe(199.9);
  });
});

describe('evaluateAggregate', () => {
  const depths = [{Depth: 12}, {Depth: 10}, {Depth: 14}];

  it('reduces the values in link order', () => {
    expect(evaluate({aggregate: 'last'}, depths)).toEqual({
      kind: 'value',
      result: 14,
      values: [12, 10, 14],
    });
  });

  it('skips blank and non-numeric values and reads numeric strings', () => {
    const records = [
      {Depth: 12},
      {Depth: null},
      {},
      {Depth: ''},
      {Depth: 'n/a'},
      {Depth: '16'},
    ];
    expect(evaluate({aggregate: 'mean'}, records)).toEqual({
      kind: 'value',
      result: 14,
      values: [12, 16],
    });
  });

  it('gives null, or a count of 0, when no record supplies a value', () => {
    expect(evaluate({aggregate: 'mean'}, [])).toEqual({
      kind: 'value',
      result: null,
      values: [],
    });
    expect(evaluate({aggregate: 'count'}, [])).toEqual({
      kind: 'value',
      result: 0,
      values: [],
    });
  });

  it('reports linked records that were not read', () => {
    expect(evaluate({aggregate: 'mean'}, undefined)).toEqual({
      kind: 'unresolved',
    });
  });

  it('reports an unset relation or value field', () => {
    for (const unset of [{relationFieldId: ''}, {childFieldId: ''}]) {
      expect(evaluate({...unset, aggregate: 'mean'}, depths).kind).toBe(
        'misconfigured'
      );
    }
  });

  it('reports a relation field that is missing or not a relation', () => {
    for (const relationFieldId of ['Nope', 'Plain-Number']) {
      expect(evaluate({relationFieldId, aggregate: 'mean'}, depths)).toEqual({
        kind: 'relation-not-found',
      });
    }
  });

  describe('with an ordering field', () => {
    // Linked out of the order they were taken in.
    const readings = [
      {Depth: 199.9, 'Taken-At': '2026-01-01T16:00:00Z'},
      {Depth: 200, 'Taken-At': '2026-01-01T12:00:00Z'},
      {Depth: 198, 'Taken-At': '2026-01-01T20:00:00Z'},
    ];
    const settled = {
      orderByFieldId: 'Taken-At',
      toleranceFieldId: 'Tolerance',
      minimumOrderGap: 240,
      aggregate: 'settled',
    };

    it('takes first and last from the ordering, not the links', () => {
      expect(
        evaluate({orderByFieldId: 'Taken-At', aggregate: 'first'}, readings)
      ).toEqual({kind: 'value', result: 200, values: [200, 199.9, 198]});
    });

    it('leaves out a record with no ordering value', () => {
      expect(
        evaluate({orderByFieldId: 'Taken-At', aggregate: 'last'}, [
          {Depth: 197},
          ...readings.slice(0, 2),
        ])
      ).toEqual({kind: 'value', result: 199.9, values: [200, 199.9]});
    });

    it('settles within the tolerance this record holds', () => {
      expect(evaluate(settled, readings, {Tolerance: 0.2})).toEqual({
        kind: 'value',
        result: 199.9,
        values: [200, 199.9, 198],
      });
    });

    it('is blank while no pair is within the tolerance', () => {
      expect(evaluate(settled, readings, {Tolerance: 0.01})).toEqual({
        kind: 'value',
        result: null,
        values: [200, 199.9, 198],
      });
    });

    it('waits on a tolerance field holding no number, naming its label', () => {
      for (const Tolerance of [undefined, '', 'tight', NaN]) {
        const resolution = evaluate(settled, readings, {Tolerance});
        expect(resolution.kind).toBe('awaiting-input');
        expect(resolution).toHaveProperty(
          'reason',
          expect.stringContaining('Settling tolerance')
        );
      }
    });

    it('names the field ID when the tolerance field has no label', () => {
      expect(
        evaluate(
          {...settled, toleranceFieldId: 'Unlabelled-Tolerance'},
          readings
        )
      ).toHaveProperty(
        'reason',
        expect.stringContaining('Unlabelled-Tolerance')
      );
    });

    it('reports a settled aggregate with no ordering or tolerance field', () => {
      for (const missing of ['orderByFieldId', 'toleranceFieldId']) {
        expect(
          evaluate({...settled, [missing]: undefined}, readings, {
            Tolerance: 0.2,
          }).kind
        ).toBe('misconfigured');
      }
    });
  });
});

describe('recomputeAggregateFields', () => {
  const readings = [{Depth: 12}, {Depth: 10}, {Depth: 14}];

  // Null records stand for linked records that were not read.
  const recompute = (
    values: ValuesObject,
    records: ValuesObject[] | null = readings,
    formId = 'TEST'
  ) =>
    recomputeAggregateFields({
      values,
      uiSpecification: uiSpec,
      formId,
      context: records ? {aggregateRecords: {Readings: records}} : {},
    });

  beforeEach(() => {
    // Broken-Aggregate logs its unreadable parameters on every pass.
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('replaces a stored value that no longer matches the linked records', () => {
    expect(recompute({'Mean-Depth': 99})).toEqual({
      changes: true,
      updates: {'Mean-Depth': 12},
    });
  });

  it('reports no change when the stored value is current', () => {
    expect(recompute({'Mean-Depth': 12})).toEqual({
      changes: false,
      updates: {},
    });
  });

  it('gives null when the linked records supply no value', () => {
    expect(recompute({'Mean-Depth': 12}, [])).toEqual({
      changes: true,
      updates: {'Mean-Depth': null},
    });
  });

  it('keeps stored values when the linked records were not read', () => {
    expect(recompute({'Mean-Depth': 99, 'Settled-Depth': 5}, null)).toEqual({
      changes: false,
      updates: {},
    });
  });

  it('keeps the stored value of an aggregate it cannot evaluate', () => {
    const {updates} = recompute({
      'Mean-Depth': 12,
      'Orphan-Aggregate': 7,
      'Broken-Aggregate': 8,
      'Unset-Child-Aggregate': 9,
    });
    expect(updates).toEqual({});
  });

  it('clears a settled value while its tolerance is blank', () => {
    const {updates} = recompute({'Mean-Depth': 12, 'Settled-Depth': 199.9});
    expect(updates).toEqual({'Settled-Depth': null});
  });

  it('ignores aggregate fields of another form', () => {
    expect(recompute({'Mean-Depth': 99}, readings, 'READING')).toEqual({
      changes: false,
      updates: {},
    });
  });
});
