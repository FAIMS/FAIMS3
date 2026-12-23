// SPDX-License-Identifier: Apache-2.0
/**
 * Tests for record-feature hydration over a mixed notebook: a spatial form
 * (with a Map field) and a non-spatial form.
 *
 * The central case is the one that makes the read notebook-wide rather than
 * per-form: a record whose GIS field is no longer reachable from its own form
 * (moved to another form, or dropped from every view) must still plot, because
 * its AVP still holds the geometry.
 */
import {
  compileUiSpecConditionals,
  MinimalRecordMetadata,
  type CompiledNotebookUiSpec,
  type NotebookUiSpec,
} from '@faims3/data-model';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, renderHook, waitFor} from '@testing-library/react';
import React, {ReactNode} from 'react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {
  getGISFields,
  groupRecordFeaturesByForm,
  recordFeatureCollectionsEqual,
  useRecordFeatures,
  type RecordFeatureCollection,
  type RecordGeoJSONFeature,
} from './recordFeatures';

const {getFieldValues} = vi.hoisted(() => ({getFieldValues: vi.fn()}));

vi.mock('@faims3/data-model', async importOriginal => {
  const actual = await importOriginal<typeof import('@faims3/data-model')>();
  return {
    ...actual,
    DataEngine: class {
      hydrated = {getFieldValues};
    },
  };
});

vi.mock('../../../utils/database', () => ({
  localGetDataDb: () => ({}),
}));

const POINT_FEATURE = {
  type: 'Feature',
  geometry: {type: 'Point', coordinates: [151.2, -33.9]},
  properties: null,
};

/**
 * A two-form notebook: 'Site' carries a MapFormField, 'Observation' carries
 * only a text field. Mirrors the common parent-site / child-observation shape
 * where most records belong to the non-spatial form.
 *
 * `orphan_location` is a spatial field that no view references, standing in for
 * a field moved to another form or dropped from its section after capture.
 */
const rawUiSpec: NotebookUiSpec = {
  fields: {
    site_location: {
      'component-namespace': 'mapping-plugin',
      'component-name': 'MapFormField',
      'type-returned': 'faims-core::JSON',
      'component-parameters': {name: 'site_location'},
    },
    orphan_location: {
      'component-namespace': 'mapping-plugin',
      'component-name': 'MapFormField',
      'type-returned': 'faims-core::JSON',
      'component-parameters': {name: 'orphan_location'},
    },
    obs_note: {
      'component-namespace': 'formik-material-ui',
      'component-name': 'TextField',
      'type-returned': 'faims-core::String',
      'component-parameters': {name: 'obs_note'},
    },
  },
  views: {
    'site-section': {fields: ['site_location']},
    'obs-section': {fields: ['obs_note']},
  },
  viewsets: {
    Site: {views: ['site-section']},
    Observation: {views: ['obs-section']},
  },
  visible_types: ['Site', 'Observation'],
  settings: {showQrCodeButton: false},
  schemaVersion: '1',
};
compileUiSpecConditionals(rawUiSpec);
// Same cast as the app's compiledSpecService: the compiler attaches its
// artifacts in place
const uiSpec = rawUiSpec as CompiledNotebookUiSpec;

const makeRecord = (
  recordId: string,
  revisionId: string,
  type: string
): MinimalRecordMetadata => ({
  projectId: 'test-project',
  recordId,
  revisionId,
  type,
  created: new Date(0),
  createdBy: 'tester',
  updated: new Date(0),
  updatedBy: 'tester',
  conflicts: false,
  deleted: false,
});

const siteRecord = makeRecord('rec-site', 'frev-site', 'Site');
const obsRecord = makeRecord('rec-obs', 'frev-obs', 'Observation');

const recordTypes = ['Site', 'Observation'];

// No retry override here: the hook sets `retry: 2` explicitly, which wins over
// any client default, so failing-query tests must budget for its backoff.
const wrapper = ({children}: {children: ReactNode}) => (
  <QueryClientProvider client={new QueryClient()}>
    {children}
  </QueryClientProvider>
);

/** Render the hook over `records` and wait for the query to settle. */
const renderFeatures = async (records: MinimalRecordMetadata[] | undefined) => {
  const {result} = renderHook(
    () =>
      useRecordFeatures({
        projectId: 'test-project',
        uiSpec,
        records,
        recordTypes,
      }),
    {wrapper}
  );
  await waitFor(() => expect(result.current.data).toBeDefined());
  return result;
};

beforeEach(() => {
  getFieldValues.mockReset();
  getFieldValues.mockResolvedValue({site_location: POINT_FEATURE});
});

describe('getGISFields', () => {
  it('returns every spatial field in the notebook, reachable from a view or not', () => {
    expect(getGISFields(uiSpec).sort()).toEqual([
      'orphan_location',
      'site_location',
    ]);
  });
});

describe('useRecordFeatures', () => {
  it('extracts a feature tagged with its owning record', async () => {
    const result = await renderFeatures([siteRecord]);

    const features = result.current.data!.features;
    expect(features).toHaveLength(1);
    expect(features[0].properties).toEqual({
      name: 'rec-site',
      record_id: 'rec-site',
      revision_id: 'frev-site',
      form_id: 'Site',
    });
    expect(getFieldValues).toHaveBeenCalledWith({
      revisionId: 'frev-site',
      fields: expect.arrayContaining(['site_location', 'orphan_location']),
    });
  });

  it('still builds the collection when one record contributes nothing', async () => {
    getFieldValues.mockImplementation(({revisionId}: {revisionId: string}) =>
      Promise.resolve(
        revisionId === 'frev-obs' ? {} : {site_location: POINT_FEATURE}
      )
    );

    const result = await renderFeatures([siteRecord, obsRecord]);

    expect(result.current.isError).toBe(false);
    expect(result.current.data!.features).toHaveLength(1);
    expect(result.current.data!.features[0].properties?.record_id).toBe(
      'rec-site'
    );
  });

  it('still plots geometry held in a field its form no longer references', async () => {
    // The Observation form has no spatial field, but this record's AVPs carry
    // one — the field was moved away or dropped from the section after capture.
    getFieldValues.mockResolvedValue({orphan_location: POINT_FEATURE});

    const result = await renderFeatures([obsRecord]);

    expect(result.current.data!.features).toHaveLength(1);
    expect(result.current.data!.features[0].properties?.record_id).toBe(
      'rec-obs'
    );
  });

  it('expands a FeatureCollection into one feature per member', async () => {
    getFieldValues.mockResolvedValue({
      site_location: {
        type: 'FeatureCollection',
        features: [POINT_FEATURE, POINT_FEATURE],
      },
    });

    const result = await renderFeatures([siteRecord]);

    expect(result.current.data!.features).toHaveLength(2);
  });

  it('skips a malformed GIS value without failing the query', async () => {
    getFieldValues.mockResolvedValue({
      site_location: {type: 'Feature', geometry: null},
    });

    const result = await renderFeatures([siteRecord]);

    expect(result.current.data!.features).toHaveLength(0);
    expect(result.current.isError).toBe(false);
  });

  // The hook's `retry: 2` schedules 1s + 2s backoff timers before settling;
  // advance fake timers so every retry still executes without sleeping 3s.
  it('surfaces a systemic read failure instead of showing an empty map', async () => {
    vi.useFakeTimers();
    try {
      // A database that will not open must not look like "no geometry here"
      getFieldValues.mockRejectedValue(new Error('database is closed'));

      const {result} = renderHook(
        () =>
          useRecordFeatures({
            projectId: 'test-project',
            uiSpec,
            records: [siteRecord],
            recordTypes,
          }),
        {wrapper}
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      expect(result.current.isError).toBe(true);
      expect(result.current.data).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the current collection while a newly synced record hydrates', async () => {
    let releaseObservation: (value: unknown) => void = () => {};
    getFieldValues.mockImplementation(({revisionId}: {revisionId: string}) => {
      if (revisionId === 'frev-obs') {
        return new Promise(resolve => {
          releaseObservation = resolve;
        });
      }
      return Promise.resolve({site_location: POINT_FEATURE});
    });

    const client = new QueryClient();
    const stableWrapper = ({children}: {children: ReactNode}) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );

    const {result, rerender} = renderHook(
      ({records}: {records: MinimalRecordMetadata[]}) =>
        useRecordFeatures({
          projectId: 'test-project',
          uiSpec,
          records,
          recordTypes,
        }),
      {wrapper: stableWrapper, initialProps: {records: [siteRecord]}}
    );

    await waitFor(() => expect(result.current.data?.features).toHaveLength(1));
    const firstCollection = result.current.data;

    rerender({records: [siteRecord, obsRecord]});

    expect(result.current.isLoading).toBe(false);
    expect(result.current.data).toBe(firstCollection);
    expect(result.current.data?.features).toHaveLength(1);

    await act(async () => {
      releaseObservation({site_location: POINT_FEATURE});
    });
    await waitFor(() => expect(result.current.data?.features).toHaveLength(2));
    expect(result.current.data).not.toBe(firstCollection);
    expect(
      result.current.data?.features.map(feature => feature.properties.record_id)
    ).toEqual(['rec-site', 'rec-obs']);
  });

  it('re-extracts when the same revision later stamps updated', async () => {
    getFieldValues.mockResolvedValueOnce({});
    getFieldValues.mockResolvedValueOnce({site_location: POINT_FEATURE});

    const client = new QueryClient();
    const stableWrapper = ({children}: {children: ReactNode}) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );

    const {result, rerender} = renderHook(
      ({records}: {records: MinimalRecordMetadata[]}) =>
        useRecordFeatures({
          projectId: 'test-project',
          uiSpec,
          records,
          recordTypes,
        }),
      {wrapper: stableWrapper, initialProps: {records: [siteRecord]}}
    );

    await waitFor(() => expect(result.current.data?.features).toHaveLength(0));

    rerender({
      records: [{...siteRecord, updated: new Date(1)}],
    });

    await waitFor(() => expect(result.current.data?.features).toHaveLength(1));
    expect(getFieldValues).toHaveBeenCalledTimes(2);
  });

  it('picks up a record appended onto the same array instance', async () => {
    const records = [siteRecord];
    const client = new QueryClient();
    const stableWrapper = ({children}: {children: ReactNode}) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );

    const {result, rerender} = renderHook(
      ({records}: {records: MinimalRecordMetadata[]}) =>
        useRecordFeatures({
          projectId: 'test-project',
          uiSpec,
          records,
          recordTypes,
        }),
      {wrapper: stableWrapper, initialProps: {records}}
    );

    await waitFor(() => expect(result.current.data?.features).toHaveLength(1));
    records.push(obsRecord);
    rerender({records});
    await waitFor(() => expect(result.current.data?.features).toHaveLength(2));
  });

  it('stays disabled and touches no database when there are no records', async () => {
    const {result} = renderHook(
      () =>
        useRecordFeatures({
          projectId: 'test-project',
          uiSpec,
          records: undefined,
          recordTypes,
        }),
      {wrapper}
    );

    // The query is gated off, so it never resolves to a collection at all
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.data).toBeUndefined();
    expect(getFieldValues).not.toHaveBeenCalled();
  });
});

describe('recordFeatureCollectionsEqual', () => {
  const feature = (recordId: string): RecordGeoJSONFeature => ({
    type: 'Feature',
    geometry: {type: 'Point', coordinates: [151.2, -33.9]},
    properties: {
      name: recordId,
      record_id: recordId,
      revision_id: `${recordId}-rev`,
      form_id: 'Site',
    },
  });

  it('treats rebuilt collections of the same features as equal', () => {
    const collection = {
      type: 'FeatureCollection' as const,
      features: [feature('a')],
    };
    expect(
      recordFeatureCollectionsEqual(collection, {
        type: 'FeatureCollection',
        features: [feature('a')],
      })
    ).toBe(true);
    expect(
      recordFeatureCollectionsEqual(collection, {
        type: 'FeatureCollection',
        features: [feature('b')],
      })
    ).toBe(false);
    expect(
      recordFeatureCollectionsEqual(
        {type: 'FeatureCollection', features: []},
        undefined
      )
    ).toBe(false);
    // Identity key: same record/rev/form, different coordinates, still equal
    const moved = feature('a');
    moved.geometry = {type: 'Point', coordinates: [0, 0]};
    expect(
      recordFeatureCollectionsEqual(collection, {
        type: 'FeatureCollection',
        features: [moved],
      })
    ).toBe(true);

    // Growing LineString tracks on the same working revision must invalidate equality
    const shortLine: RecordGeoJSONFeature = {
      ...feature('a'),
      geometry: {
        type: 'LineString',
        coordinates: [
          [151.2, -33.9],
          [151.201, -33.901],
        ],
      },
    };
    const longerLine: RecordGeoJSONFeature = {
      ...feature('a'),
      geometry: {
        type: 'LineString',
        coordinates: [
          [151.2, -33.9],
          [151.201, -33.901],
          [151.202, -33.902],
        ],
      },
    };
    expect(
      recordFeatureCollectionsEqual(
        {type: 'FeatureCollection', features: [shortLine]},
        {type: 'FeatureCollection', features: [longerLine]}
      )
    ).toBe(false);
  });

  it('includes GPSTrack fields in getGISFields', () => {
    const withTrack: NotebookUiSpec = {
      ...rawUiSpec,
      fields: {
        ...rawUiSpec.fields,
        walk_track: {
          'component-namespace': 'faims-custom',
          'component-name': 'GPSTrack',
          'type-returned': 'faims-core::JSON',
          'component-parameters': {name: 'walk_track'},
        },
      },
    };
    expect(getGISFields(withTrack)).toContain('walk_track');
  });
});

describe('groupRecordFeaturesByForm', () => {
  const feature = (formId: string, recordId: string): RecordGeoJSONFeature => ({
    type: 'Feature',
    geometry: {type: 'Point', coordinates: [151.2, -33.9]},
    properties: {
      name: recordId,
      record_id: recordId,
      revision_id: `${recordId}-rev`,
      form_id: formId,
    },
  });

  it('splits a mixed collection into one FeatureCollection per form', () => {
    const collection: RecordFeatureCollection = {
      type: 'FeatureCollection',
      features: [
        feature('Site', 'a'),
        feature('Observation', 'b'),
        feature('Site', 'c'),
      ],
    };

    const grouped = groupRecordFeaturesByForm(collection);
    expect([...grouped.keys()]).toEqual(['Site', 'Observation']);
    expect(grouped.get('Site')?.features).toHaveLength(2);
    expect(grouped.get('Observation')?.features).toHaveLength(1);
  });
});
