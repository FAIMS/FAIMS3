// SPDX-License-Identifier: Apache-2.0
import {
  CompiledUiSpecModel,
  compileUiSpecConditionals,
  runDerivedFieldPasses,
} from '../src';

function field(typeReturned: string, componentName = 'TextField') {
  return {
    'component-namespace': 'faims-custom',
    'component-name': componentName,
    'type-returned': typeReturned,
    'component-parameters': {},
  };
}

// The template is listed before the computed field it embeds.
const makeSpec = (): CompiledUiSpecModel => {
  const fields = {
    Label: {
      ...field('faims-core::String', 'TemplatedStringField'),
      'component-parameters': {template: 'Area {{Area}}'},
    },
    Area: {
      ...field('faims-core::Number', 'ComputedNumber'),
      'component-parameters': {expression: '{Width} * {Height}'},
    },
    Width: field('faims-core::Number'),
    Height: field('faims-core::Number'),
  };
  const spec: any = {
    viewsets: {Plot: {views: ['Plot-view'], label: 'Plot'}},
    views: {'Plot-view': {fields: Object.keys(fields), label: 'Plot'}},
    fields,
  };
  compileUiSpecConditionals(spec);
  return spec as CompiledUiSpecModel;
};

describe('runDerivedFieldPasses', () => {
  const stale = {Width: 5, Height: 4, Area: 1, Label: 'Area 1'};

  it('renders a template from the computed value of the same run', () => {
    const {changes, updates} = runDerivedFieldPasses({
      values: stale,
      uiSpecification: makeSpec(),
      formId: 'Plot',
      context: {},
    });
    expect(changes).toBe(true);
    expect(updates).toEqual({Area: 20, Label: 'Area 20'});
  });

  it('leaves templated strings as stored when the pass is off', () => {
    const {changes, updates} = runDerivedFieldPasses({
      values: stale,
      uiSpecification: makeSpec(),
      formId: 'Plot',
      context: {},
      templated: false,
    });
    expect(changes).toBe(true);
    expect(updates).toEqual({Area: 20});
  });

  it('reports no change when every derived value is current', () => {
    const {changes, updates} = runDerivedFieldPasses({
      values: {Width: 5, Height: 4, Area: 20, Label: 'Area 20'},
      uiSpecification: makeSpec(),
      formId: 'Plot',
      context: {},
    });
    expect(changes).toBe(false);
    expect(updates).toEqual({});
  });
});

// A settled aggregate reads a computed tolerance, and a computed field reads
// the aggregate.
const makeAggregateSpec = (): CompiledUiSpecModel => {
  const fields = {
    Doubled: {
      ...field('faims-core::Number', 'ComputedNumber'),
      'component-parameters': {expression: '{Settled} * 2'},
    },
    Settled: {
      ...field('faims-core::Number', 'AggregateField'),
      'component-parameters': {
        relationFieldId: 'Readings',
        childFieldId: 'Depth',
        orderByFieldId: 'Hour',
        toleranceFieldId: 'Tolerance',
        aggregate: 'settled',
      },
    },
    Tolerance: {
      ...field('faims-core::Number', 'ComputedNumber'),
      'component-parameters': {expression: '{Precision} / 10'},
    },
    Precision: field('faims-core::Number'),
    Readings: {
      ...field('faims-core::Relationship', 'RelatedRecordSelector'),
      'component-parameters': {
        related_type: 'Reading',
        relation_type: 'faims-core::Child',
        multiple: true,
      },
    },
    Summary: {
      ...field('faims-core::String', 'TemplatedStringField'),
      'component-parameters': {template: 'Settled at {{Settled}}'},
    },
    Depth: field('faims-core::Number'),
    Hour: field('faims-core::Number'),
  };
  const spec: any = {
    viewsets: {
      Test: {views: ['Test-view'], label: 'Test'},
      Reading: {views: ['Reading-view'], label: 'Reading'},
    },
    views: {
      'Test-view': {
        fields: [
          'Doubled',
          'Settled',
          'Tolerance',
          'Precision',
          'Readings',
          'Summary',
        ],
        label: 'Test',
      },
      'Reading-view': {fields: ['Depth', 'Hour'], label: 'Reading'},
    },
    fields,
  };
  compileUiSpecConditionals(spec);
  return spec as CompiledUiSpecModel;
};

describe('runDerivedFieldPasses with an aggregate', () => {
  const context = {
    aggregateRecords: {
      Readings: [
        {Depth: 200, Hour: 0},
        {Depth: 199.9, Hour: 4},
      ],
    },
  };

  it('runs computed, aggregate, computed, then templated', () => {
    const {changes, updates} = runDerivedFieldPasses({
      values: {Precision: 2},
      uiSpecification: makeAggregateSpec(),
      formId: 'Test',
      context,
    });
    expect(changes).toBe(true);
    expect(updates).toEqual({
      Tolerance: 0.2,
      Settled: 199.9,
      Doubled: 399.8,
      Summary: 'Settled at 199.9',
    });
  });

  it('replaces a computed value that read a stale aggregate', () => {
    const {updates} = runDerivedFieldPasses({
      values: {Precision: 2, Tolerance: 0.2, Settled: 50, Doubled: 100},
      uiSpecification: makeAggregateSpec(),
      formId: 'Test',
      context,
      templated: false,
    });
    expect(updates).toEqual({Settled: 199.9, Doubled: 399.8});
  });

  it('reports no change for a computed value the aggregate left as stored', () => {
    // Doubled is current, but the first computed pass reads the stale Settled.
    const {updates} = runDerivedFieldPasses({
      values: {Precision: 2, Tolerance: 0.2, Settled: 50, Doubled: 399.8},
      uiSpecification: makeAggregateSpec(),
      formId: 'Test',
      context,
      templated: false,
    });
    expect(updates).toEqual({Settled: 199.9});
  });

  it('reports no change when every derived value is current', () => {
    const {changes, updates} = runDerivedFieldPasses({
      values: {
        Precision: 2,
        Tolerance: 0.2,
        Settled: 199.9,
        Doubled: 399.8,
        Summary: 'Settled at 199.9',
      },
      uiSpecification: makeAggregateSpec(),
      formId: 'Test',
      context,
    });
    expect(changes).toBe(false);
    expect(updates).toEqual({});
  });

  it('keeps stored aggregate values when the linked records were not read', () => {
    const {updates} = runDerivedFieldPasses({
      values: {Precision: 2, Tolerance: 0.2, Settled: 50, Doubled: 100},
      uiSpecification: makeAggregateSpec(),
      formId: 'Test',
      context: {},
      templated: false,
    });
    expect(updates).toEqual({});
  });
});
