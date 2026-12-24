// SPDX-License-Identifier: Apache-2.0
import {describe, expect, it} from 'vitest';
import {getFieldSpec} from '../../../fields';
import type {FieldType} from '../../../state/initial';
import {
  getAggregateConfigErrors,
  isAggregatableField,
  isOrderableField,
} from './aggregateConfig';

const spec = (type: string, name: string, params: object = {}): FieldType => {
  const field = getFieldSpec(type);
  Object.assign(field['component-parameters'], {name, ...params});
  return field;
};

// Site holds Reading children; the aggregate under test is on Site.
const build = (aggregateParams: object) => {
  const allFields: Record<string, FieldType> = {
    readings: spec('RelatedRecordSelector', 'readings', {
      related_type: 'Reading',
      relation_type: 'faims-core::Child',
      multiple: true,
    }),
    tolerance: spec('NumberField', 'tolerance'),
    siteName: spec('TextField', 'siteName'),
    aggregate: spec('AggregateField', 'aggregate', aggregateParams),
    depth: spec('NumberField', 'depth'),
    takenAt: spec('DateTimePicker', 'takenAt'),
    note: spec('TextField', 'note'),
  };
  return {
    field: allFields.aggregate,
    allFields,
    views: {
      siteMain: {
        label: 'Main',
        fields: ['readings', 'tolerance', 'siteName', 'aggregate'],
      },
      readingMain: {label: 'Main', fields: ['depth', 'takenAt', 'note']},
    },
    viewsets: {
      Site: {label: 'Site', views: ['siteMain']},
      Reading: {label: 'Reading', views: ['readingMain']},
    },
    viewsetId: 'Site',
  };
};

const errorsFor = (aggregateParams: object) =>
  getAggregateConfigErrors(build(aggregateParams));

describe('getAggregateConfigErrors', () => {
  it('accepts a newly added field with nothing chosen', () => {
    expect(errorsFor({})).toEqual([]);
  });

  it('accepts a complete mean', () => {
    expect(
      errorsFor({
        relationFieldId: 'readings',
        childFieldId: 'depth',
        aggregate: 'mean',
      })
    ).toEqual([]);
  });

  it('accepts a complete settled value', () => {
    expect(
      errorsFor({
        relationFieldId: 'readings',
        childFieldId: 'depth',
        orderByFieldId: 'takenAt',
        toleranceFieldId: 'tolerance',
        minimumOrderGap: 10,
        aggregate: 'settled',
      })
    ).toEqual([]);
  });

  it('reports a relation field that is gone or is not a relation', () => {
    for (const relationFieldId of ['deleted', 'siteName', 'depth']) {
      expect(
        errorsFor({relationFieldId, childFieldId: 'depth', aggregate: 'mean'})
      ).toEqual([
        'The selected related records field no longer exists on this form.',
      ]);
    }
  });

  it('reports a value field that is not on the linked form', () => {
    expect(
      errorsFor({
        relationFieldId: 'readings',
        childFieldId: 'tolerance',
        aggregate: 'mean',
      })
    ).toEqual([
      'The selected field to aggregate no longer exists on the linked form.',
    ]);
  });

  it('reports an ordering field that is not on the linked form', () => {
    expect(
      errorsFor({
        relationFieldId: 'readings',
        childFieldId: 'depth',
        orderByFieldId: 'deleted',
        aggregate: 'last',
      })
    ).toEqual([
      'The selected ordering field no longer exists on the linked form.',
    ]);
  });

  it('reports a tolerance field that is not on this form', () => {
    expect(
      errorsFor({
        relationFieldId: 'readings',
        childFieldId: 'depth',
        orderByFieldId: 'takenAt',
        toleranceFieldId: 'depth',
        aggregate: 'settled',
      })
    ).toEqual(['The selected tolerance field no longer exists on this form.']);
  });

  it('asks a settled value for its ordering and tolerance fields', () => {
    expect(
      errorsFor({
        relationFieldId: 'readings',
        childFieldId: 'depth',
        aggregate: 'settled',
      })
    ).toEqual([
      'A settled value needs a field to order the records by.',
      'A settled value needs a tolerance field.',
    ]);
  });

  it('reports settings it cannot read', () => {
    expect(
      errorsFor({
        relationFieldId: 'readings',
        childFieldId: 'depth',
        aggregate: 'median',
      })
    ).toEqual(['The aggregate settings are not valid.']);
  });
});

describe('field filters', () => {
  const {allFields} = build({});

  it('aggregates number fields, including other aggregates', () => {
    expect(isAggregatableField(allFields.depth)).toBe(true);
    expect(isAggregatableField(allFields.aggregate)).toBe(true);
    expect(isAggregatableField(allFields.note)).toBe(false);
    expect(isAggregatableField(allFields.takenAt)).toBe(false);
  });

  it('orders by number and date fields', () => {
    expect(isOrderableField(allFields.depth)).toBe(true);
    expect(isOrderableField(allFields.takenAt)).toBe(true);
    expect(isOrderableField(allFields.note)).toBe(false);
  });
});
