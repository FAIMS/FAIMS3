// SPDX-License-Identifier: Apache-2.0
/**
 * @file Tests for the Map Collection plan's record map. OpenLayers draws
 * nothing in jsdom, so the map is a stub that holds the vector layers the
 * component adds, the MapComponent stub captures what it hands the Layers
 * panel, and the shared tap helper (tested in mapTaps.test.ts) is driven
 * directly. What is tested: which overlay each entry lands in, the paint the
 * panel controls, and what a tap on a planned entry offers.
 */
import '@testing-library/jest-dom';
import {type MapCollectionPlanEntry} from '@faims3/data-model';
import type {RecordFormLayer, RecordFormLayerPatch} from '@faims3/forms';
import {act, render, screen, waitFor} from '@testing-library/react';
import type VectorLayer from 'ol/layer/Vector';
import {get as getProjection} from 'ol/proj';
import type VectorSource from 'ol/source/Vector';
import type {Style} from 'ol/style';
import type CircleStyle from 'ol/style/Circle';
import type {StyleFunction} from 'ol/style/Style';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {PLAN_ENTRY_LAYER_COLORS, planEntryLayerId} from './planEntryLayers';
import {PlanRecordMap} from './PlanRecordMap';
import type {
  PlanRecordFeatureCollection,
  PlanRecordFeatureProps,
} from './planRecordMapFeatures';

const PROJECT_ID = 'project-1';
const PLAN_ID = 'sites';

/**
 * What the stubbed map, MapComponent and tap helper hold between the
 * component and the test.
 */
const harness = vi.hoisted(() => {
  const state: {
    tappedFeature: PlanRecordFeatureProps | undefined;
    onTap: ((pixel: number[]) => void) | undefined;
    layers: unknown[];
    panel:
      | {
          extent?: number[];
          recordLayers?: RecordFormLayer[];
          onUpdateRecordLayer?: (
            id: string,
            patch: RecordFormLayerPatch
          ) => void;
          onResetRecordLayers?: () => void;
        }
      | undefined;
  } = {
    tappedFeature: undefined,
    onTap: undefined,
    layers: [],
    panel: undefined,
  };
  return {state};
});

const stubMap = {
  addLayer: (layer: unknown) => harness.state.layers.push(layer),
  removeLayer: (layer: unknown) => {
    harness.state.layers = harness.state.layers.filter(l => l !== layer);
  },
  getView: () => ({getProjection: () => getProjection('EPSG:3857')}),
  forEachFeatureAtPixel: (
    _pixel: number[],
    callback: (feature: {
      getProperties: () => PlanRecordFeatureProps;
    }) => unknown
  ) =>
    harness.state.tappedFeature
      ? callback({getProperties: () => harness.state.tappedFeature!})
      : undefined,
};

vi.mock('@faims3/forms', async importOriginal => {
  const actual = await importOriginal<typeof import('@faims3/forms')>();
  const {useEffect} = await import('react');
  return {
    ...actual,
    MapComponent: (props: {
      parentSetMap: (map: unknown) => void;
      extent?: number[];
      recordLayers?: RecordFormLayer[];
      onUpdateRecordLayer?: (id: string, patch: RecordFormLayerPatch) => void;
      onResetRecordLayers?: () => void;
    }) => {
      harness.state.panel = props;
      useEffect(() => {
        props.parentSetMap(stubMap);
      }, []);
      return <div data-testid="map-component" />;
    },
  };
});

vi.mock('../mapTaps', async importOriginal => {
  const actual = await importOriginal<typeof import('../mapTaps')>();
  return {
    ...actual,
    listenForMapTaps: ({onTap}: {onTap: (pixel: number[]) => void}) => {
      harness.state.onTap = onTap;
      return () => {};
    },
    popoverAnchorForPixel: () => ({left: 50, top: 120}),
  };
});

const entries: Record<string, MapCollectionPlanEntry> = {
  'planned-1': {
    fields: {Name: 'Site 1'},
    spatial: {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: {type: 'Point', coordinates: [151, -33]},
          properties: null,
        },
      ],
    },
  },
  'planned-2': {
    fields: {Name: 'Site 2'},
    spatial: {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: {type: 'Point', coordinates: [152, -34]},
          properties: null,
        },
      ],
    },
  },
};

const collection = (
  createdRefs: string[] = []
): PlanRecordFeatureCollection => ({
  type: 'FeatureCollection',
  features: Object.entries(entries).map(([reference, entry]) => ({
    type: 'Feature',
    geometry: entry.spatial.features[0].geometry,
    properties: {
      reference,
      planReference: `${PLAN_ID}/${reference}`,
      created: createdRefs.includes(reference),
    },
  })),
});

type TestLayer = VectorLayer<VectorSource>;

/** The vector layers on the map, in the order added: created, then pending. */
const mapLayers = () => harness.state.layers as TestLayer[];

const referencesIn = (layer: TestLayer) =>
  layer
    .getSource()!
    .getFeatures()
    .map(f => f.get('reference'));

/** The point style the layer draws a feature of this entry in. */
const circleFor = (layer: TestLayer, reference: string) => {
  const style = (layer.getStyle() as StyleFunction)(
    {
      get: (key: string) => (key === 'reference' ? reference : undefined),
    } as never,
    1
  ) as Style;
  return style.getImage() as CircleStyle;
};

const panelLayer = (status: 'created' | 'pending') =>
  harness.state.panel!.recordLayers!.find(
    l => l.id === planEntryLayerId(PLAN_ID, status)
  )!;

const renderMap = ({
  features = collection(),
  canCreateRecord = true,
}: {
  features?: PlanRecordFeatureCollection;
  canCreateRecord?: boolean;
} = {}) => {
  const onCreate = vi.fn();
  const onOpen = vi.fn();
  const props = {
    projectId: PROJECT_ID,
    planId: PLAN_ID,
    entries,
    fieldLabels: {Name: 'Site name'},
    recordLabel: 'Site',
    canCreateRecord,
    onCreate,
    onOpen,
  };
  const view = render(<PlanRecordMap {...props} features={features} />);
  const rerender = (next: PlanRecordFeatureCollection) =>
    view.rerender(<PlanRecordMap {...props} features={next} />);
  return {onCreate, onOpen, rerender};
};

/** Tap the map on a planned entry, as the shared tap helper would report it. */
const tapFeature = (tapped: PlanRecordFeatureProps) => {
  harness.state.tappedFeature = tapped;
  act(() => harness.state.onTap!([10, 20]));
};

describe('PlanRecordMap', () => {
  beforeEach(() => {
    harness.state.tappedFeature = undefined;
    harness.state.onTap = undefined;
    harness.state.layers = [];
    harness.state.panel = undefined;
    localStorage.clear();
  });

  it('still shows the map, for its map layers, when nothing is planned', () => {
    renderMap({features: {type: 'FeatureCollection', features: []}});
    expect(screen.getByRole('alert')).toHaveTextContent(
      'no planned records to map'
    );
    expect(screen.getByTestId('map-component')).toBeInTheDocument();
  });

  it('lists a Created and a Not yet created overlay in the Layers panel', () => {
    renderMap();
    const layers = harness.state.panel!.recordLayers!;
    expect(layers.map(l => l.name)).toEqual(['Created', 'Not yet created']);
    expect(layers.every(l => l.kind === 'record-form')).toBe(true);
    expect(panelLayer('created').stroke).toBe(PLAN_ENTRY_LAYER_COLORS.created);
    expect(panelLayer('pending').stroke).toBe(PLAN_ENTRY_LAYER_COLORS.pending);
    // Pending entries need work, so they sit above created ones
    expect(panelLayer('pending').zIndex).toBeGreaterThan(
      panelLayer('created').zIndex
    );
    expect(screen.getByText('Created')).toBeInTheDocument();
    expect(screen.getByText('Not yet created')).toBeInTheDocument();
  });

  it('plots each entry in the overlay for its status, and fits to them all', () => {
    renderMap({features: collection(['planned-1'])});
    const [created, pending] = mapLayers();
    expect(referencesIn(created)).toEqual(['planned-1']);
    expect(referencesIn(pending)).toEqual(['planned-2']);
    expect(
      harness.state.panel!.extent!.map(value => Math.round(value))
    ).toEqual([151, -34, 152, -33]);
    // A status with geometry can be panned to from the Layers panel
    expect(panelLayer('created').extent4326).toBeDefined();
  });

  it('moves an entry between overlays without refitting the map', () => {
    const {rerender} = renderMap();
    const firstExtent = harness.state.panel!.extent;
    const [created, pending] = mapLayers();
    expect(referencesIn(created)).toEqual([]);

    rerender(collection(['planned-2']));
    expect(referencesIn(created)).toEqual(['planned-2']);
    expect(referencesIn(pending)).toEqual(['planned-1']);
    expect(mapLayers()).toHaveLength(2);
    expect(harness.state.panel!.extent).toBe(firstExtent);
  });

  it('draws each overlay in its panel paint, and keeps a repaint for the project', () => {
    renderMap();
    const [created] = mapLayers();
    expect(circleFor(created, 'planned-1').getFill()?.getColor()).toBe(
      PLAN_ENTRY_LAYER_COLORS.created
    );

    act(() =>
      harness.state.panel!.onUpdateRecordLayer!(
        planEntryLayerId(PLAN_ID, 'created'),
        {stroke: '#123456', visible: false}
      )
    );
    expect(circleFor(created, 'planned-1').getFill()?.getColor()).toBe(
      '#123456'
    );
    expect(created.getVisible()).toBe(false);
    expect(panelLayer('created').stroke).toBe('#123456');
    expect(
      JSON.parse(localStorage.getItem(`map-record-form-prefs:${PROJECT_ID}`)!)
    ).toMatchObject({
      [planEntryLayerId(PLAN_ID, 'created')]: {
        stroke: '#123456',
        visible: false,
      },
    });
  });

  it('resets only its own overlays, leaving the overview map layers alone', () => {
    const formLayerId = 'record-form:FORM1';
    localStorage.setItem(
      `map-record-form-prefs:${PROJECT_ID}`,
      JSON.stringify({
        [formLayerId]: {stroke: '#abcdef'},
        [planEntryLayerId(PLAN_ID, 'pending')]: {stroke: '#123456'},
      })
    );
    renderMap();
    expect(panelLayer('pending').stroke).toBe('#123456');

    act(() => harness.state.panel!.onResetRecordLayers!());
    expect(panelLayer('pending').stroke).toBe(PLAN_ENTRY_LAYER_COLORS.pending);
    const stored = JSON.parse(
      localStorage.getItem(`map-record-form-prefs:${PROJECT_ID}`)!
    );
    expect(Object.keys(stored)).toEqual([formLayerId]);
  });

  it('highlights only the entry that was tapped', () => {
    renderMap();
    tapFeature({
      reference: 'planned-1',
      planReference: `${PLAN_ID}/planned-1`,
      created: false,
    });
    const [, pending] = mapLayers();
    expect(circleFor(pending, 'planned-1').getRadius()).toBeGreaterThan(
      circleFor(pending, 'planned-2').getRadius()
    );
  });

  it('opens the record of a tapped created entry, once the opening tap has passed', async () => {
    const {onOpen} = renderMap({features: collection(['planned-1'])});
    tapFeature({
      reference: 'planned-1',
      planReference: `${PLAN_ID}/planned-1`,
      created: true,
    });

    expect(screen.getByText('Site: planned-1')).toBeInTheDocument();
    expect(screen.getByText('Site name:')).toBeInTheDocument();
    expect(screen.getByText('Site 1')).toBeInTheDocument();
    expect(screen.getByText('Record created')).toBeInTheDocument();

    // The tap that opened the popover must not also press its button
    const view = screen.getByRole('button', {name: 'View record'});
    expect(view).toBeDisabled();
    await waitFor(() => expect(view).toBeEnabled());

    view.click();
    expect(onOpen).toHaveBeenCalledWith(`${PLAN_ID}/planned-1`);
  });

  it('creates the record of a tapped pending entry', async () => {
    const {onCreate} = renderMap();
    tapFeature({
      reference: 'planned-1',
      planReference: `${PLAN_ID}/planned-1`,
      created: false,
    });

    const create = screen.getByRole('button', {name: 'Create record'});
    await waitFor(() => expect(create).toBeEnabled());

    create.click();
    expect(onCreate).toHaveBeenCalledWith('planned-1');
  });

  it('offers no way to create a record when the user may not add one', () => {
    renderMap({canCreateRecord: false});
    tapFeature({
      reference: 'planned-1',
      planReference: `${PLAN_ID}/planned-1`,
      created: false,
    });

    expect(screen.getByText('Site: planned-1')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Create record'})).toBeNull();
  });

  it('ignores a tap that lands on no planned geometry', () => {
    renderMap();
    act(() => harness.state.onTap!([10, 20]));
    expect(screen.queryByText('Site: planned-1')).toBeNull();
  });
});
