// SPDX-License-Identifier: Apache-2.0
import {render, screen} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {aggregateFieldSpec} from './index';

const relation = {
  'component-namespace': 'faims-custom',
  'component-name': 'RelatedRecordSelector',
  'component-parameters': {
    related_type: 'READING',
    relation_type: 'faims-core::Child',
    multiple: true,
  },
};

const uiSpec = {
  fields: {
    readings: relation,
    tolerance: {
      'component-namespace': 'faims-custom',
      'component-name': 'NumberField',
      'component-parameters': {label: 'Settling tolerance'},
    },
  },
};

const settled = {
  orderByFieldId: 'taken-at',
  toleranceFieldId: 'tolerance',
  aggregate: 'settled',
};

/**
 * Renders the field as a mean over `readings`, holding `value` in form state.
 * `overrides` replaces parameters and context props.
 */
const renderField = (
  value: unknown,
  overrides: Record<string, unknown> = {},
  mode: 'full' | 'preview' = 'full'
) => {
  const setFieldData = vi.fn();
  const Component = aggregateFieldSpec.component as React.ComponentType<any>;
  render(
    <Component
      name="mean-depth"
      label="Mean depth"
      required={false}
      helperText=""
      advancedHelperText=""
      fieldId="mean-depth"
      relationFieldId="readings"
      childFieldId="depth"
      aggregate="mean"
      {...overrides}
      state={{value: {data: value}, meta: {errors: []}}}
      setFieldData={setFieldData}
      setFieldAnnotation={vi.fn()}
      addAttachment={vi.fn()}
      removeAttachment={vi.fn()}
      handleBlur={vi.fn()}
      trigger={{commit: vi.fn()}}
      config={
        mode === 'preview'
          ? {mode: 'preview'}
          : {mode: 'full', recordId: 'rec-1', dataEngine: () => ({uiSpec})}
      }
    />
  );
  return {setFieldData};
};

describe('AggregateField', () => {
  it('shows the value the form holds', () => {
    renderField(12.5);
    expect(screen.getByDisplayValue('12.5')).toBeInstanceOf(HTMLInputElement);
  });

  it('shows a count of zero', () => {
    renderField(0, {aggregate: 'count'});
    expect(screen.getByDisplayValue('0')).toBeInstanceOf(HTMLInputElement);
  });

  it('is blank while the form holds no value', () => {
    renderField(null);
    expect(screen.getByRole('textbox')).toHaveProperty('value', '');
  });

  it('is read-only and never writes to the form', () => {
    const {setFieldData} = renderField(12.5);
    expect(screen.getByRole('textbox')).toHaveProperty('disabled', true);
    expect(setFieldData).not.toHaveBeenCalled();
  });

  it('reports a relation field that cannot be found', () => {
    renderField(12.5, {relationFieldId: 'not-a-relation'});
    expect(
      screen.getByDisplayValue('Configured related records field not found')
    ).toBeInstanceOf(HTMLInputElement);
  });

  it('reports an unset value field', () => {
    renderField(12.5, {childFieldId: ''});
    expect(screen.getByDisplayValue(/needs both/)).toBeInstanceOf(
      HTMLInputElement
    );
  });

  it('reports a settled aggregate with no ordering field', () => {
    renderField(12.5, {...settled, orderByFieldId: undefined});
    expect(screen.getByDisplayValue(/order the records by/)).toBeInstanceOf(
      HTMLInputElement
    );
  });

  it('reports a function it does not know', () => {
    renderField(12.5, {aggregate: 'median'});
    expect(
      screen.getByDisplayValue('This aggregate is not configured.')
    ).toBeInstanceOf(HTMLInputElement);
  });

  it('names the input a settled aggregate is waiting on', () => {
    renderField(null, {...settled, conditionValues: {tolerance: ''}});
    expect(screen.getByDisplayValue(/Settling tolerance/)).toBeInstanceOf(
      HTMLInputElement
    );
  });

  it('shows the settled value once the tolerance is entered', () => {
    renderField(199.9, {...settled, conditionValues: {tolerance: 0.2}});
    expect(screen.getByDisplayValue('199.9')).toBeInstanceOf(HTMLInputElement);
  });

  it('shows a placeholder in preview mode', () => {
    renderField(null, {}, 'preview');
    expect(
      screen.getByPlaceholderText(/shown when editing a record/)
    ).toBeInstanceOf(HTMLInputElement);
  });
});

describe('AggregateField value schema', () => {
  const schemaFor = (required: boolean) =>
    aggregateFieldSpec.fieldDataSchemaFunction!({
      required,
      relationFieldId: 'readings',
      childFieldId: 'depth',
      aggregate: 'mean',
    } as never);

  it('accepts a number, null and an absent value when not required', () => {
    const schema = schemaFor(false);
    expect(schema.safeParse(12).success).toBe(true);
    expect(schema.safeParse(null).success).toBe(true);
    expect(schema.safeParse(undefined).success).toBe(true);
  });

  it('rejects a blank value when required', () => {
    const schema = schemaFor(true);
    expect(schema.safeParse(12).success).toBe(true);
    expect(schema.safeParse(null).success).toBe(false);
  });
});
