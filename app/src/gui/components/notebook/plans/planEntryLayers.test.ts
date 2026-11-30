// SPDX-License-Identifier: Apache-2.0
import {describe, expect, it} from 'vitest';
import {
  buildPlanEntryLayers,
  PLAN_ENTRY_LAYER_COLORS,
  planEntryLayerId,
  planEntryStatusForLayerId,
  splitPlanRecordFeatures,
  withoutPlanEntryLayerPrefs,
} from './planEntryLayers';
import type {PlanRecordFeatureCollection} from './planRecordMapFeatures';

describe('planEntryLayers', () => {
  it('names each plan its own record-form layers', () => {
    expect(planEntryLayerId('a', 'created')).toBe('record-form:plan:a:created');
    expect(planEntryLayerId('b', 'pending')).not.toBe(
      planEntryLayerId('a', 'pending')
    );
    expect(planEntryStatusForLayerId('a', 'record-form:plan:a:pending')).toBe(
      'pending'
    );
    expect(
      planEntryStatusForLayerId('a', 'record-form:plan:b:pending')
    ).toBeUndefined();
    expect(planEntryStatusForLayerId('a', 'record-form:FORM1')).toBeUndefined();
  });

  it('merges stored paint over the status defaults', () => {
    const layers = buildPlanEntryLayers({
      planId: 'a',
      prefs: {
        [planEntryLayerId('a', 'pending')]: {
          visible: false,
          opacity: 0.5,
          zIndex: 990,
          stroke: '#000000',
          fill: '#00000080',
          lineWidth: 2,
          pointSize: 5,
        },
      },
      extents: {created: [1, 2, 3, 4]},
    });
    expect(layers.created).toMatchObject({
      name: 'Created',
      stroke: PLAN_ENTRY_LAYER_COLORS.created,
      visible: true,
      extent4326: [1, 2, 3, 4],
    });
    expect(layers.pending).toMatchObject({
      name: 'Not yet created',
      stroke: '#000000',
      visible: false,
    });
    expect(layers.pending.extent4326).toBeUndefined();
  });

  it('drops only one plan’s prefs', () => {
    const paint = {
      visible: true,
      opacity: 1,
      zIndex: 980,
      stroke: '#111111',
      fill: '#11111180',
      lineWidth: 4,
      pointSize: 7,
    };
    const prefs = {
      'record-form:FORM1': paint,
      [planEntryLayerId('a', 'created')]: paint,
      [planEntryLayerId('a', 'pending')]: paint,
      [planEntryLayerId('b', 'pending')]: paint,
    };
    expect(Object.keys(withoutPlanEntryLayerPrefs(prefs, 'a'))).toEqual([
      'record-form:FORM1',
      planEntryLayerId('b', 'pending'),
    ]);
  });

  it('splits plotted features by whether their record exists', () => {
    const feature = (reference: string, created: boolean) => ({
      type: 'Feature' as const,
      geometry: {type: 'Point' as const, coordinates: [0, 0]},
      properties: {reference, planReference: `p/${reference}`, created},
    });
    const collection: PlanRecordFeatureCollection = {
      type: 'FeatureCollection',
      features: [feature('1', true), feature('2', false), feature('3', true)],
    };
    const split = splitPlanRecordFeatures(collection);
    expect(split.created.features.map(f => f.properties.reference)).toEqual([
      '1',
      '3',
    ]);
    expect(split.pending.features.map(f => f.properties.reference)).toEqual([
      '2',
    ]);
  });
});
