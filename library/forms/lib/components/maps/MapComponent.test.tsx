// SPDX-License-Identifier: Apache-2.0

/*
 * Description:
 *   MapComponent compass wiring: live-cursor triangle from mocked heading
 *   plus GPS, and the iOS Safari permission gesture on pointer up.
 */

import {Capacitor} from '@capacitor/core';
import {Geolocation, Position} from '@capacitor/geolocation';
import {act, fireEvent, render, waitFor} from '@testing-library/react';
import Polygon from 'ol/geom/Polygon';
import Map from 'ol/Map';
import {toLonLat} from 'ol/proj';
import {getDistance} from 'ol/sphere';
import {RegularShape, Style} from 'ol/style';
import VectorLayer from 'ol/layer/Vector';
import VectorSource from 'ol/source/Vector';
import {beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';
import {MapComponent} from './MapComponent';
import {GPS_CURSOR_LAYER_Z_INDEX} from './layerStack';
import * as declination from './magneticDeclination';
import {MapConfig} from './types';

const headingState = vi.hoisted(() => ({
  requestWebPermission: vi.fn(),
  onHeadingChange: undefined as
    | ((update: {
        headingDeg: number | null;
        source: 'compass' | null;
        reference: 'true' | 'magnetic' | null;
      }) => void)
    | undefined,
}));

const watchState = vi.hoisted(() => ({
  callback: undefined as
    | ((position: Position | null, err?: {message?: string}) => void)
    | undefined,
}));

vi.mock('../../hooks/useDeviceHeading', () => ({
  useDeviceHeading: (onHeadingChange: typeof headingState.onHeadingChange) => {
    headingState.onHeadingChange = onHeadingChange;
    return {
      requestWebPermission: headingState.requestWebPermission,
    };
  },
}));

vi.mock('../../hooks/useLocation', () => ({
  useCurrentLocation: () => ({data: undefined}),
  getCoordinates: (position?: Position) =>
    position
      ? [position.coords.longitude, position.coords.latitude]
      : undefined,
}));

vi.mock('./tileDB/TileStore', async () => {
  const {default: VectorLayer} = await import('ol/layer/Vector');
  const {default: VectorSource} = await import('ol/source/Vector');
  return {
    createTileStore: () => ({
      getTileLayer: () => new VectorLayer({source: new VectorSource()}),
      hasSatellite: () => false,
      getSatelliteLayer: () => undefined,
      getVectorZoomRange: () => [0, 20],
      getSatelliteZoomRange: () => [0, 20],
      getAttribution: () => '',
      getSatelliteAttribution: () => '',
    }),
  };
});

vi.mock('@capacitor/geolocation', () => ({
  Geolocation: {
    watchPosition: vi.fn(
      (
        _options: unknown,
        callback: (position: Position | null, err?: {message?: string}) => void
      ) => {
        watchState.callback = callback;
        return Promise.resolve('watch-1');
      }
    ),
    clearWatch: vi.fn().mockResolvedValue(undefined),
  },
}));

const MAP_CONFIG: MapConfig = {
  mapSource: 'osm',
  mapSourceKey: '',
  mapStyle: 'basic',
};

const SYDNEY: Position = {
  timestamp: Date.now(),
  coords: {
    latitude: -33.87,
    longitude: 151.21,
    accuracy: 10,
    altitude: null,
    altitudeAccuracy: null,
    heading: 45,
    speed: 1.5,
  },
};

/** Create a GPS sample with a chosen course and speed. */
function gpsSample(heading: number | null, speed: number | null): Position {
  return {
    ...SYDNEY,
    timestamp: Date.now(),
    coords: {...SYDNEY.coords, heading, speed},
  };
}

/** Find the three-point heading marker image in the map's live-cursor layer. */
function headingTriangle(map: Map): RegularShape | undefined {
  for (const layer of map.getLayers().getArray()) {
    if (
      layer.getZIndex() !== GPS_CURSOR_LAYER_Z_INDEX ||
      !(layer instanceof VectorLayer)
    ) {
      continue;
    }
    const source = layer.getSource() as VectorSource | null;
    for (const feature of source?.getFeatures() ?? []) {
      const style = feature.getStyle();
      if (style instanceof Style) {
        const image = style.getImage();
        if (image instanceof RegularShape && image.getPoints() === 3) {
          return image;
        }
      }
    }
  }
  return undefined;
}

/** Mount the map test fixture and wait for OpenLayers initialization. */
async function renderMap(): Promise<Map> {
  let created: Map | undefined;
  render(
    <div style={{width: 400, height: 400}}>
      <MapComponent
        config={MAP_CONFIG}
        parentSetMap={map => {
          created = map;
        }}
        center={[151.21, -33.87]}
        showControls={false}
        autoFlyToCurrentLocation={false}
      />
    </div>
  );

  await waitFor(() => {
    expect(created).toBeDefined();
  });
  return created!;
}

describe('MapComponent heading', () => {
  beforeAll(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
  });

  beforeEach(() => {
    headingState.requestWebPermission.mockReset();
    headingState.onHeadingChange = undefined;
    watchState.callback = undefined;
  });

  it('starts a new watch after an error on iOS, where the old one is dead', async () => {
    const platform = vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('ios');
    await renderMap();
    vi.mocked(Geolocation.watchPosition).mockClear();
    vi.mocked(Geolocation.clearWatch).mockClear();
    vi.useFakeTimers();
    try {
      await act(async () => {
        watchState.callback?.(null, {message: 'position unavailable'});
      });
      // At once, as a GPS track clears its own at the same time
      expect(Geolocation.clearWatch).toHaveBeenCalledExactlyOnceWith({
        id: 'watch-1',
      });
      expect(Geolocation.watchPosition).not.toHaveBeenCalled();

      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(Geolocation.watchPosition).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      platform.mockRestore();
    }
  });

  it('keeps the same watch after an error on other platforms', async () => {
    await renderMap();
    vi.mocked(Geolocation.clearWatch).mockClear();
    await act(async () => {
      watchState.callback?.(null, {message: 'timeout'});
    });
    expect(Geolocation.clearWatch).not.toHaveBeenCalled();
  });

  it('renders accuracy in metres and only changes geometry for a changed fix', async () => {
    const map = await renderMap();
    const layer = map
      .getLayers()
      .getArray()
      .find(
        layer => layer.getZIndex() === GPS_CURSOR_LAYER_Z_INDEX
      ) as VectorLayer;
    const source = layer.getSource() as VectorSource;
    const accuracy = source.getFeatures().find(feature => {
      const style = feature.getStyle();
      return style instanceof Style && style.getZIndex() === 1;
    })!;
    const style = accuracy.getStyle() as Style;
    expect(accuracy.getGeometry()).toBeUndefined();
    expect(style.getImage()).toBeNull();

    await act(async () => {
      watchState.callback?.(SYDNEY);
    });
    const polygon = accuracy.getGeometry() as Polygon;
    expect(polygon).toBeInstanceOf(Polygon);
    for (const vertex of polygon.getCoordinates()[0]) {
      expect(
        getDistance(
          [SYDNEY.coords.longitude, SYDNEY.coords.latitude],
          toLonLat(vertex)
        )
      ).toBeCloseTo(SYDNEY.coords.accuracy);
    }

    await act(async () => {
      map.getView().setZoom(20);
      map.getView().setRotation(Math.PI / 3);
      headingState.onHeadingChange?.({
        headingDeg: 90,
        source: 'compass',
        reference: 'true',
      });
      watchState.callback?.(gpsSample(180, 2));
    });
    expect(accuracy.getGeometry()).toBe(polygon);

    await act(async () => {
      watchState.callback?.({
        ...SYDNEY,
        coords: {...SYDNEY.coords, accuracy: 200},
      });
    });
    expect(accuracy.getGeometry()).not.toBe(polygon);
    expect(accuracy.getStyle()).toBe(style);

    const resizedPolygon = accuracy.getGeometry();
    await act(async () => {
      watchState.callback?.({
        ...SYDNEY,
        coords: {...SYDNEY.coords, longitude: 151.22, accuracy: 200},
      });
    });
    expect(accuracy.getGeometry()).not.toBe(resizedPolygon);

    const missingAccuracy = {...SYDNEY.coords};
    Reflect.deleteProperty(missingAccuracy, 'accuracy');
    for (const coords of [
      missingAccuracy,
      {...SYDNEY.coords, accuracy: 0},
      {...SYDNEY.coords, accuracy: -1},
      {...SYDNEY.coords, accuracy: NaN},
      {...SYDNEY.coords, accuracy: Infinity},
      {...SYDNEY.coords, latitude: NaN},
      {...SYDNEY.coords, longitude: 181},
    ]) {
      await act(async () => {
        watchState.callback?.(SYDNEY);
      });
      expect(accuracy.getGeometry()).toBeInstanceOf(Polygon);
      await act(async () => {
        watchState.callback?.({...SYDNEY, coords});
      });
      expect(accuracy.getGeometry()).toBeUndefined();
    }

    for (const [longitude, latitude] of [
      [179.9999, 0],
      [-179.9999, 0],
      [0, 85.05112878],
    ]) {
      await act(async () => {
        watchState.callback?.({
          ...SYDNEY,
          coords: {...SYDNEY.coords, longitude, latitude, accuracy: 200},
        });
      });
      const extent = accuracy.getGeometry()!.getExtent();
      expect(extent.every(Number.isFinite)).toBe(true);
      expect(extent[2] - extent[0]).toBeLessThan(5000);
    }

    const getExtent = vi
      .spyOn(Polygon.prototype, 'getExtent')
      .mockReturnValueOnce([NaN, 0, 1, 1]);
    try {
      await act(async () => {
        watchState.callback?.(SYDNEY);
      });
      expect(accuracy.getGeometry()).toBeUndefined();
    } finally {
      getExtent.mockRestore();
    }

    await act(async () => {
      watchState.callback?.(SYDNEY);
    });
    expect(accuracy.getGeometry()).toBeInstanceOf(Polygon);
  });

  it('draws the live-cursor triangle from the mocked compass heading', async () => {
    const map = await renderMap();

    await act(async () => {
      headingState.onHeadingChange?.({
        headingDeg: 90,
        source: 'compass',
        reference: 'true',
      });
      watchState.callback?.(SYDNEY);
      watchState.callback?.(gpsSample(180, 2));
    });

    const triangle = headingTriangle(map);
    expect(triangle).toBeDefined();
    expect(triangle!.getRotation()).toBeCloseTo((90 * Math.PI) / 180 + Math.PI);
  });

  it('corrects a magnetic compass heading using the live GPS fix', async () => {
    const map = await renderMap();
    const date = new Date('2025-01-01T00:00:00Z');
    const {latitude, longitude} = SYDNEY.coords;
    const magneticDeclination = declination.magneticDeclination;
    const trueHeading = 90 + magneticDeclination(latitude, longitude, date);
    // Fix only the WMM calculation date so OpenLayers keeps its real clock.
    const declinationSpy = vi
      .spyOn(declination, 'magneticDeclination')
      .mockImplementation((lat, lon) => magneticDeclination(lat, lon, date));

    try {
      act(() => {
        watchState.callback?.(SYDNEY);
        headingState.onHeadingChange?.({
          headingDeg: 90,
          source: 'compass',
          reference: 'magnetic',
        });
      });

      expect(headingTriangle(map)?.getRotation()).toBeCloseTo(
        (trueHeading * Math.PI) / 180 + Math.PI
      );
    } finally {
      declinationSpy.mockRestore();
    }
  });

  it('updates the existing triangle image for each compass sample', async () => {
    const map = await renderMap();
    await act(async () => {
      watchState.callback?.(SYDNEY);
    });

    act(() => {
      headingState.onHeadingChange?.({
        headingDeg: 90,
        source: 'compass',
        reference: 'true',
      });
    });

    const initialTriangle = headingTriangle(map);
    expect(initialTriangle?.getRotation()).toBeCloseTo(Math.PI * 1.5);

    act(() => {
      headingState.onHeadingChange?.({
        headingDeg: 125,
        source: 'compass',
        reference: 'true',
      });
    });

    const updatedTriangle = headingTriangle(map);
    expect(updatedTriangle).toBe(initialTriangle);
    expect(updatedTriangle!.getRotation()).toBeCloseTo(
      (125 * Math.PI) / 180 + Math.PI
    );
  });

  it('falls back to GPS heading when the compass is missing', async () => {
    const map = await renderMap();

    await act(async () => {
      watchState.callback?.(SYDNEY);
    });

    const triangle = headingTriangle(map);
    expect(triangle).toBeDefined();
    expect(triangle!.getRotation()).toBeCloseTo((45 * Math.PI) / 180 + Math.PI);
  });

  it('gives a newly available compass heading priority over GPS course', async () => {
    const map = await renderMap();
    await act(async () => {
      watchState.callback?.(gpsSample(180, 1.5));
    });
    const triangle = headingTriangle(map);
    expect(triangle).toBeDefined();
    expect(triangle!.getRotation()).toBeCloseTo(
      (180 * Math.PI) / 180 + Math.PI
    );

    act(() => {
      headingState.onHeadingChange?.({
        headingDeg: 90,
        source: 'compass',
        reference: 'true',
      });
    });

    expect(headingTriangle(map)).toBe(triangle);
    expect(triangle!.getRotation()).toBeCloseTo((90 * Math.PI) / 180 + Math.PI);
  });

  it('hides GPS course at low speed', async () => {
    const map = await renderMap();
    await act(async () => {
      watchState.callback?.(gpsSample(45, 1.5));
    });

    const triangle = headingTriangle(map);
    expect(triangle).toBeDefined();
    expect(triangle!.getRotation()).toBeCloseTo((45 * Math.PI) / 180 + Math.PI);

    await act(async () => {
      watchState.callback?.(gpsSample(120, 0));
      watchState.callback?.(gpsSample(200, 0.4));
    });

    expect(headingTriangle(map)).toBeUndefined();
  });

  it('accepts GPS course at the 0.5 m/s speed threshold', async () => {
    const map = await renderMap();
    await act(async () => {
      watchState.callback?.(gpsSample(90, 0.5));
    });

    const triangle = headingTriangle(map);
    expect(triangle).toBeDefined();
    expect(triangle!.getRotation()).toBeCloseTo((90 * Math.PI) / 180 + Math.PI);
  });

  it('ignores GPS course when speed is unavailable', async () => {
    const map = await renderMap();
    await act(async () => {
      watchState.callback?.(gpsSample(90, null));
    });

    expect(headingTriangle(map)).toBeUndefined();
  });

  it('hides GPS course after stopping and restores it when movement resumes', async () => {
    const map = await renderMap();
    await act(async () => {
      watchState.callback?.(gpsSample(45, 1.5));
    });

    const triangle = headingTriangle(map);
    expect(triangle).toBeDefined();

    await act(async () => {
      watchState.callback?.(gpsSample(270, 0));
    });
    expect(headingTriangle(map)).toBeUndefined();

    await act(async () => {
      watchState.callback?.(gpsSample(135, 1.6));
    });
    expect(headingTriangle(map)).toBe(triangle);
    expect(triangle!.getRotation()).toBeCloseTo(
      (135 * Math.PI) / 180 + Math.PI
    );
  });

  it('keeps the triangle hidden until a valid compass or moving GPS heading arrives', async () => {
    const map = await renderMap();
    await act(async () => {
      watchState.callback?.(gpsSample(null, 1.5));
      watchState.callback?.(gpsSample(90, 0.4));
    });
    expect(headingTriangle(map)).toBeUndefined();

    await act(async () => {
      watchState.callback?.(gpsSample(90, 1.5));
    });
    expect(headingTriangle(map)).toBeDefined();
  });

  it('hides the triangle when all heading sources become unavailable and restores it on recovery', async () => {
    const map = await renderMap();

    await act(async () => {
      watchState.callback?.(gpsSample(null, 0));
      headingState.onHeadingChange?.({
        headingDeg: 90,
        source: 'compass',
        reference: 'true',
      });
    });

    const triangle = headingTriangle(map);
    expect(triangle).toBeDefined();

    act(() => {
      headingState.onHeadingChange?.({
        headingDeg: null,
        source: null,
        reference: null,
      });
    });

    expect(headingTriangle(map)).toBeUndefined();

    act(() => {
      headingState.onHeadingChange?.({
        headingDeg: 90,
        source: 'compass',
        reference: 'true',
      });
    });
    expect(headingTriangle(map)).toBe(triangle);
    expect(triangle!.getRotation()).toBeCloseTo((90 * Math.PI) / 180 + Math.PI);
  });

  it('keeps a valid compass heading visible while stationary', async () => {
    const map = await renderMap();
    act(() => {
      headingState.onHeadingChange?.({
        headingDeg: 90,
        source: 'compass',
        reference: 'true',
      });
      watchState.callback?.(gpsSample(180, 0));
    });
    expect(headingTriangle(map)?.getRotation()).toBeCloseTo(
      (90 * Math.PI) / 180 + Math.PI
    );
  });

  it('hides the triangle until a GPS fix arrives', async () => {
    const map = await renderMap();
    act(() => {
      headingState.onHeadingChange?.({
        headingDeg: 90,
        source: 'compass',
        reference: 'true',
      });
    });
    expect(headingTriangle(map)).toBeUndefined();

    act(() => watchState.callback?.(SYDNEY));
    expect(headingTriangle(map)?.getRotation()).toBeCloseTo(Math.PI * 1.5);
  });

  it('requests web orientation permission on pointer up', async () => {
    const map = await renderMap();

    fireEvent.pointerUp(map.getTargetElement());

    expect(headingState.requestWebPermission).toHaveBeenCalledTimes(1);
  });
});
