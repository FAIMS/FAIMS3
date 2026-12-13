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
