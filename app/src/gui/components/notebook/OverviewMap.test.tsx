// SPDX-License-Identifier: Apache-2.0
import '@testing-library/jest-dom/vitest';
import {
  compileUiSpecConditionals,
  type CompiledNotebookUiSpec,
  type NotebookUiSpec,
} from '@faims3/data-model';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, fireEvent, render, screen, waitFor} from '@testing-library/react';
import type Map from 'ol/Map';
import {cloneElement} from 'react';
import {useMapFullscreen} from '../../../../../library/forms/lib/components/maps/useMapFullscreen';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import type {RecordFeatureCollection} from './recordFeatures';

const mapProps = vi.hoisted(() => ({
  current: undefined as
    | {
        parentSetMap: (map: Map) => void;
        onFullscreenChange?: (isFullscreen: boolean) => void;
        canChangeFullscreen?: () => boolean;
        recordLayers?: Array<{
          id: string;
          formId: string;
          name: string;
          kind: string;
          visible: boolean;
        }>;
        onUpdateRecordLayer?: (id: string, patch: {visible?: boolean}) => void;
        onResetRecordLayers?: () => void;
      }
    | undefined,
  mounts: 0,
  navigate: undefined as (() => void) | undefined,
  recordAtPixel: undefined as
    | RecordFeatureCollection['features'][number]['properties']
    | undefined,
}));

const popoverTest = vi.hoisted(() => ({suppressExit: false}));

vi.mock('@mui/material', async importOriginal => {
  const actual = await importOriginal<typeof import('@mui/material')>();
  const {forwardRef} = await import('react');

  /** Run MUI's transition without delivering its exit callback. */
  const GrowWithoutExit = forwardRef<
    unknown,
    React.ComponentProps<typeof actual.Grow>
  >(({onExited: _onExited, ...props}, ref) => (
    <actual.Grow {...props} ref={ref} />
  ));

  /** Use the real popover with an interrupted exit when requested. */
  const Popover = (props: React.ComponentProps<typeof actual.Popover>) => (
    <actual.Popover
      {...props}
      slots={
        popoverTest.suppressExit
          ? {...props.slots, transition: GrowWithoutExit}
          : props.slots
      }
    />
  );

  return {...actual, Popover};
});

vi.mock('@faims3/forms', async importOriginal => {
  const React = await import('react');
  const actual = await importOriginal<typeof import('@faims3/forms')>();
  return {
    ...actual,
    MapComponent: (props: (typeof mapProps)['current']) => {
      mapProps.current = props;
      React.useEffect(() => {
        mapProps.mounts += 1;
      }, []);
      const target = React.useRef<HTMLDivElement>(null);
      const {isFullscreen, toggleFullscreen} = useMapFullscreen(
        true,
        props?.canChangeFullscreen
      );
      const onFullscreenChange = props?.onFullscreenChange;
      React.useLayoutEffect(() => {
        onFullscreenChange?.(isFullscreen);
      }, [isFullscreen, onFullscreenChange]);
      const parentSetMap = props?.parentSetMap;
      React.useEffect(() => {
        const element = target.current;
        const record = mapProps.recordAtPixel;
        if (element && record) {
          parentSetMap?.({
            getTargetElement: () => element,
            getEventPixel: () => [30, 30],
            forEachFeatureAtPixel: (
              _pixel: number[],
              callback: (feature: {
                getProperties: () => typeof record;
              }) => unknown
            ) => callback({getProperties: () => record}),
          } as unknown as Map);
        }
      }, [parentSetMap]);
      return (
        <div ref={target} data-testid="overview-map">
          <button onClick={toggleFullscreen}>
            {isFullscreen ? 'Close fullscreen' : 'Open fullscreen'}
          </button>
        </div>
      );
    },
  };
});

vi.mock('../../../buildconfig', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../buildconfig')>();
  return {
    ...actual,
    getMapConfig: () => ({}),
  };
});

vi.mock('../../../context/notebookRoute', () => ({
  useNotebookRoute: () => ({
    notebook: {serverId: 'server', projectId: 'project-1'},
  }),
}));

vi.mock('react-router-dom', async () => {
  const {forwardRef} = await import('react');
  return {
    Link: forwardRef<HTMLButtonElement, React.ComponentProps<'button'>>(
      ({children, onClick}, ref) => (
        <button
          ref={ref}
          onClick={event => {
            onClick?.(event);
            if (!event.defaultPrevented) mapProps.navigate?.();
          }}
        >
          {children}
        </button>
      )
    ),
  };
});

const features = vi.hoisted(() => ({
  data: {
    type: 'FeatureCollection',
    features: [],
  } as RecordFeatureCollection | undefined,
  isLoading: false,
  isError: false,
  error: null as Error | null,
}));

vi.mock('./recordFeatures', () => ({
  recordFeatureSyncKey: (collection?: RecordFeatureCollection) =>
    (collection?.features ?? [])
      .map(
        feature =>
          `${feature.properties.record_id}:${feature.properties.revision_id}:${feature.properties.form_id}`
      )
      .join('|'),
  groupRecordFeaturesByForm: (collection: RecordFeatureCollection) => {
    const grouped = new Map<string, RecordFeatureCollection['features']>();
    for (const feature of collection.features) {
      const formId = feature.properties.form_id;
      const list = grouped.get(formId) ?? [];
      list.push(feature);
      grouped.set(formId, list);
    }
    return new Map(
      [...grouped.entries()].map(([formId, items]) => [
        formId,
        {type: 'FeatureCollection' as const, features: items},
      ])
    );
  },
  useRecordFeatures: () => ({
    data: features.data,
    isLoading: features.isLoading,
    isError: features.isError,
    error: features.error,
    dataEngine: {hydrated: {getHydratedRecord: () => new Promise(() => {})}},
    gisFields: ['site_location'],
  }),
}));

import {OverviewMap} from './OverviewMap';

const rawUiSpec: NotebookUiSpec = {
  fields: {
    site_location: {
      'component-namespace': 'mapping-plugin',
      'component-name': 'MapFormField',
      'type-returned': 'faims-core::JSON',
      'component-parameters': {name: 'site_location'},
    },
  },
  views: {
    'site-section': {fields: ['site_location']},
    'obs-section': {fields: ['site_location']},
  },
  viewsets: {
    Site: {views: ['site-section'], label: 'Sites'},
    Observation: {views: ['obs-section'], label: 'Observations'},
  },
  visible_types: ['Site', 'Observation'],
  settings: {showQrCodeButton: false},
  schemaVersion: '1',
};
compileUiSpecConditionals(rawUiSpec);
const uiSpec = rawUiSpec as CompiledNotebookUiSpec;

const feature = (
  formId: string,
  recordId: string
): RecordFeatureCollection['features'][number] => ({
  type: 'Feature',
  geometry: {type: 'Point', coordinates: [151.2, -33.9]},
  properties: {
    name: recordId,
    record_id: recordId,
    revision_id: `${recordId}-rev`,
    form_id: formId,
  },
});

describe('OverviewMap record layers', () => {
  beforeEach(() => {
    localStorage.clear();
    mapProps.current = undefined;
    mapProps.mounts = 0;
    features.isLoading = false;
    features.isError = false;
    features.error = null;
    features.data = {
      type: 'FeatureCollection',
      features: [feature('Site', 'site-1'), feature('Observation', 'obs-1')],
    };
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('passes one styleable layer per form with spatial records to the map', () => {
    render(
      <OverviewMap
        uiSpec={uiSpec}
        project_id="project-1"
        records={{allRecords: []}}
      />
    );

    expect(screen.getByTestId('overview-map')).toBeInTheDocument();
    const layers = mapProps.current?.recordLayers ?? [];
    expect(layers.map(layer => layer.name)).toEqual(['Observations', 'Sites']);
    expect(layers.every(layer => layer.kind === 'record-form')).toBe(true);
    expect(layers.every(layer => layer.visible)).toBe(true);
  });

  it('hides a form layer through the same panel patch path', () => {
    const {rerender} = render(
      <OverviewMap
        uiSpec={uiSpec}
        project_id="project-1"
        records={{allRecords: []}}
      />
    );

    act(() => {
      mapProps.current?.onUpdateRecordLayer?.('record-form:Site', {
        visible: false,
      });
    });
    rerender(
      <OverviewMap
        uiSpec={uiSpec}
        project_id="project-1"
        records={{allRecords: []}}
      />
    );

    const site = mapProps.current?.recordLayers?.find(
      layer => layer.formId === 'Site'
    );
    expect(site?.visible).toBe(false);
    expect(
      JSON.parse(
        localStorage.getItem('map-record-form-prefs:project-1') ?? '{}'
      )['record-form:Site'].visible
    ).toBe(false);
  });

  it('restores default record-layer paint when the panel resets', () => {
    const {rerender} = render(
      <OverviewMap
        uiSpec={uiSpec}
        project_id="project-1"
        records={{allRecords: []}}
      />
    );

    act(() => {
      mapProps.current?.onUpdateRecordLayer?.('record-form:Site', {
        visible: false,
      });
    });
    rerender(
      <OverviewMap
        uiSpec={uiSpec}
        project_id="project-1"
        records={{allRecords: []}}
      />
    );
    expect(
      mapProps.current?.recordLayers?.find(layer => layer.formId === 'Site')
        ?.visible
    ).toBe(false);

    act(() => {
      mapProps.current?.onResetRecordLayers?.();
    });
    rerender(
      <OverviewMap
        uiSpec={uiSpec}
        project_id="project-1"
        records={{allRecords: []}}
      />
    );

    const layers = mapProps.current?.recordLayers ?? [];
    expect(layers.every(layer => layer.visible)).toBe(true);
    expect(
      JSON.parse(
        localStorage.getItem('map-record-form-prefs:project-1') ?? '{}'
      )
    ).toEqual({});
  });

  it('shows the map when there are no records with location data', () => {
    features.data = {type: 'FeatureCollection', features: []};

    render(
      <OverviewMap
        uiSpec={uiSpec}
        project_id="project-1"
        records={{allRecords: []}}
      />
    );

    expect(screen.getByTestId('overview-map')).toBeInTheDocument();
    expect(
      screen.queryByText(/No records with location data/)
    ).not.toBeInTheDocument();
    expect(mapProps.current?.recordLayers).toEqual([]);
  });

  it('shows the map while the first record features are still loading', () => {
    features.isLoading = true;
    features.data = undefined;

    render(
      <OverviewMap
        uiSpec={uiSpec}
        project_id="project-1"
        records={{allRecords: []}}
      />
    );

    expect(screen.getByTestId('overview-map')).toBeInTheDocument();
    expect(screen.queryByText(/Loading map data/)).not.toBeInTheDocument();
  });

  it('shows an error instead of an empty map when hydration fails', () => {
    features.isError = true;
    features.error = new Error('database is closed');
    features.data = undefined;

    render(
      <OverviewMap
        uiSpec={uiSpec}
        project_id="project-1"
        records={{allRecords: []}}
      />
    );

    expect(screen.queryByTestId('overview-map')).not.toBeInTheDocument();
    expect(
      screen.getByText(/Failed to load map data: database is closed/)
    ).toBeInTheDocument();
  });

  it('keeps the map mounted when a newly synced record hydrates', () => {
    const {rerender} = render(
      <OverviewMap
        uiSpec={uiSpec}
        project_id="project-1"
        records={{allRecords: []}}
      />
    );
    expect(screen.getByTestId('overview-map')).toBeInTheDocument();
    expect(mapProps.mounts).toBe(1);

    features.isLoading = true;
    features.data = undefined;
    rerender(
      <OverviewMap
        uiSpec={uiSpec}
        project_id="project-1"
        records={{allRecords: []}}
      />
    );

    expect(screen.getByTestId('overview-map')).toBeInTheDocument();
    expect(mapProps.mounts).toBe(1);

    features.isLoading = false;
    features.data = {
      type: 'FeatureCollection',
      features: [
        feature('Site', 'site-1'),
        feature('Observation', 'obs-1'),
        feature('Site', 'site-2'),
      ],
    };
    rerender(
      <OverviewMap
        uiSpec={uiSpec}
        project_id="project-1"
        records={{allRecords: []}}
      />
    );

    expect(screen.getByTestId('overview-map')).toBeInTheDocument();
    expect(mapProps.mounts).toBe(1);
    expect(
      mapProps.current?.recordLayers?.map(layer => layer.formId).sort()
    ).toEqual(['Observation', 'Site']);
  });
});

/** Mount the overview with a tappable record and the real MUI popover. */
function renderRecordMap() {
  mapProps.recordAtPixel = feature('Site', 'site-1').properties;
  features.data = {type: 'FeatureCollection', features: []};
  const client = new QueryClient();
  client.setQueryData(
    ['overview-map-record', 'project-1', 'site-1', 'site-1-rev'],
    {
      hrid: 'Test record',
      record: {formId: 'Site', created: new Date().toISOString()},
    }
  );
  const tree = (
    <QueryClientProvider client={client}>
      <OverviewMap
        uiSpec={uiSpec}
        project_id="project-1"
        records={{allRecords: []}}
      />
    </QueryClientProvider>
  );
  const rendered = render(tree);
  mapProps.navigate = rendered.unmount;
  const target = screen.getByTestId('overview-map');

  /** Open the popover through the map target's pointer handlers. */
  const tapRecord = () => {
    fireEvent.pointerDown(target);
    fireEvent.pointerUp(target);
  };

  /** Send Escape from the focused popover content. */
  const dismissRecord = () =>
    fireEvent.keyDown(screen.getByRole('button', {name: 'View record'}), {
      key: 'Escape',
    });

  /** Wait until MUI completes the exit and removes the portal. */
  const waitForExit = () =>
    waitFor(() =>
      expect(document.querySelector('.MuiPopover-root')).toBeNull()
    );

  return {
    target,
    tapRecord,
    dismissRecord,
    waitForExit,
    rerender: () =>
      rendered.rerender(
        cloneElement(tree, {}, cloneElement(tree.props.children))
      ),
  };
}

describe('OverviewMap record popover scroll locking', () => {
  beforeEach(() => {
    document.body.style.overflow = 'auto';
  });

  afterEach(() => {
    mapProps.recordAtPixel = undefined;
    mapProps.navigate = undefined;
    popoverTest.suppressExit = false;
    features.isError = false;
    document.body.style.removeProperty('overflow');
  });

  it('restores scrolling when fullscreen entry and a record tap are batched', async () => {
    const {tapRecord, dismissRecord, waitForExit} = renderRecordMap();
    const toggle = screen.getByRole('button', {name: 'Open fullscreen'});
    const writes = vi.spyOn(document.body.style, 'overflow', 'set');
    try {
      act(() => {
        fireEvent.click(toggle);
        tapRecord();
      });
      expect(writes).toHaveBeenCalledTimes(1);
    } finally {
      writes.mockRestore();
    }
    dismissRecord();
    await waitForExit();
    if (toggle.textContent === 'Close fullscreen') fireEvent.click(toggle);
    expect(document.body.style.overflow).toBe('auto');
  });

  it('uses the inline lock when fullscreen exit and a record tap are batched', async () => {
    const {tapRecord, dismissRecord, waitForExit} = renderRecordMap();
    const toggle = screen.getByRole('button', {name: 'Open fullscreen'});
    fireEvent.click(toggle);
    act(() => {
      fireEvent.click(toggle);
      tapRecord();
    });
    expect(toggle).toHaveTextContent('Open fullscreen');
    expect(document.body.style.overflow).toBe('hidden');

    dismissRecord();
    await waitForExit();
    expect(document.body.style.overflow).toBe('auto');
  });

  it('allows fullscreen again after an error removes an open popover', () => {
    const {tapRecord, rerender} = renderRecordMap();
    tapRecord();
    features.isError = true;
    rerender();
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(document.body.style.overflow).toBe('auto');

    features.isError = false;
    rerender();
    expect(screen.queryByRole('button', {name: 'View record'})).toBeNull();
    const toggle = screen.getByRole('button', {name: 'Open fullscreen'});
    fireEvent.click(toggle);
    expect(toggle).toHaveTextContent('Close fullscreen');
  });

  it('allows fullscreen after MUI releases the inline lock without an exit callback', () => {
    popoverTest.suppressExit = true;
    const {target, tapRecord, dismissRecord} = renderRecordMap();
    const enterFullscreen = screen.getByRole('button', {
      name: 'Open fullscreen',
    });
    tapRecord();
    expect(document.body.style.overflow).toBe('hidden');
    fireEvent.click(enterFullscreen);
    expect(enterFullscreen).toHaveTextContent('Open fullscreen');

    const style = document.body.style;
    const setProperty = style.setProperty.bind(style);
    const guardAtRestore: (boolean | undefined)[] = [];
    const restoreSpy = vi
      .spyOn(style, 'setProperty')
      .mockImplementation((property, value, priority) => {
        if (property === 'overflow' && value === 'auto') {
          guardAtRestore.push(mapProps.current?.canChangeFullscreen?.());
        }
        setProperty(property, value, priority);
      });
    try {
      dismissRecord();
      expect(guardAtRestore).toEqual([false]);
      expect(mapProps.current?.canChangeFullscreen?.()).toBe(true);
    } finally {
      restoreSpy.mockRestore();
    }
    expect(document.querySelector('.MuiPopover-root')).not.toBeNull();
    expect(document.body.style.overflow).toBe('auto');
    fireEvent.click(enterFullscreen);
    expect(enterFullscreen).toHaveTextContent('Close fullscreen');
    expect(screen.getByTestId('overview-map')).toBe(target);
    fireEvent.click(enterFullscreen);
    expect(document.body.style.overflow).toBe('auto');
  });

  it('dismisses the popover before allowing Escape to exit fullscreen', () => {
    const {tapRecord, dismissRecord} = renderRecordMap();
    fireEvent.click(screen.getByRole('button', {name: 'Open fullscreen'}));
    const exitFullscreen = screen.getByRole('button', {
      name: 'Close fullscreen',
    });
    const overflowWrites = vi.spyOn(document.body.style, 'overflow', 'set');
    try {
      tapRecord();
      expect(overflowWrites).not.toHaveBeenCalled();
    } finally {
      overflowWrites.mockRestore();
    }
    fireEvent.click(exitFullscreen);
    fireEvent.keyDown(window, {key: 'Escape'});
    expect(exitFullscreen).toHaveTextContent('Close fullscreen');

    dismissRecord();
    expect(exitFullscreen).toHaveTextContent('Close fullscreen');
    expect(document.querySelector('.MuiPopover-root')).not.toBeNull();
    expect(document.body.style.overflow).toBe('hidden');
    fireEvent.keyDown(window, {key: 'Escape'});
    expect(exitFullscreen).toHaveTextContent('Open fullscreen');
    expect(document.body.style.overflow).toBe('auto');
  });

  it('keeps fullscreen entry blocked if a record reopens during dismissal', async () => {
    const {tapRecord, dismissRecord, waitForExit} = renderRecordMap();
    const enterFullscreen = screen.getByRole('button', {
      name: 'Open fullscreen',
    });
    tapRecord();
    dismissRecord();
    tapRecord();
    fireEvent.click(enterFullscreen);
    expect(enterFullscreen).toHaveTextContent('Open fullscreen');
    expect(document.body.style.overflow).toBe('hidden');

    dismissRecord();
    await waitForExit();
    fireEvent.click(enterFullscreen);
    expect(enterFullscreen).toHaveTextContent('Close fullscreen');
  });

  it.each(['inline', 'fullscreen'] as const)(
    'restores overflow when View record navigates from %s',
    async mode => {
      const {tapRecord} = renderRecordMap();
      if (mode === 'fullscreen') {
        fireEvent.click(screen.getByRole('button', {name: 'Open fullscreen'}));
      }
      tapRecord();
      const viewRecord = screen.getByRole('button', {name: 'View record'});
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 410));
      });
      fireEvent.click(viewRecord);
      expect(screen.queryByTestId('overview-map')).not.toBeInTheDocument();
      expect(viewRecord).not.toBeInTheDocument();
      expect(document.body.style.overflow).toBe('auto');
    }
  );
});
