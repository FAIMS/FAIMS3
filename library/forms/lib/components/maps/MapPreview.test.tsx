// SPDX-License-Identifier: Apache-2.0
import '@testing-library/jest-dom/vitest';
import {render, screen} from '@testing-library/react';
import TileLayer from 'ol/layer/Tile';
import Map from 'ol/Map';
import {afterEach, beforeAll, describe, expect, it, vi} from 'vitest';
import {MapPreview} from './MapPreview';

// The real base map fetches its style and tiles
vi.mock('./tileDB/TileStore', () => ({
  createTileStore: () => ({getTileLayer: () => new TileLayer()}),
}));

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

afterEach(() => vi.restoreAllMocks());

const config = {
  mapSource: 'osm' as const,
  mapSourceKey: '',
  mapStyle: 'basic' as const,
};
const line = (...coordinates: number[][]) => ({
  type: 'Feature',
  properties: {},
  geometry: {type: 'LineString', coordinates},
});

describe('MapPreview', () => {
  it('keeps one map as its value changes, and disposes of it when removed', () => {
    const dispose = vi.spyOn(Map.prototype, 'dispose');
    const {container, rerender, unmount} = render(
      <MapPreview config={config} value={line([150, -33], [151, -34])} />
    );
    const viewport = container.querySelector('.ol-viewport');
    expect(viewport).toBeTruthy();

    rerender(
      <MapPreview
        config={config}
        value={line([150, -33], [151, -34], [152, -35])}
      />
    );
    expect(container.querySelectorAll('.ol-viewport')).toHaveLength(1);
    expect(container.querySelector('.ol-viewport')).toBe(viewport);
    expect(dispose).not.toHaveBeenCalled();

    unmount();
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('shows nothing without a value, and says so if it is not valid', () => {
    const {container, rerender} = render(
      <MapPreview config={config} value={null} />
    );
    expect(container).toBeEmptyDOMElement();
    rerender(<MapPreview config={config} value={{type: 'nonsense'}} />);
    expect(screen.getByText(/No valid GeoJSON/)).toBeVisible();
  });
});
