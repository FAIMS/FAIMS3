// SPDX-License-Identifier: Apache-2.0
import '@testing-library/jest-dom/vitest';
import {fireEvent, render, screen} from '@testing-library/react';
import type {GeoJSONFeatureCollection} from 'ol/format/GeoJSON';
import {useEffect} from 'react';
import {describe, expect, it, vi} from 'vitest';
import MapWrapper from './MapWrapper';

vi.mock('../../../components/maps/MapComponent', () => ({
  MapComponent: ({parentSetMap}: {parentSetMap: (map: unknown) => void}) => {
    useEffect(() => {
      parentSetMap({
        addLayer: vi.fn(),
        addInteraction: vi.fn(),
        removeLayer: vi.fn(),
        updateSize: vi.fn(),
        getLayers: () => ({forEach: vi.fn()}),
        getView: () => ({
          getProjection: () => 'EPSG:3857',
          setZoom: vi.fn(),
          setCenter: vi.fn(),
        }),
      });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return <div data-testid="mock-map" />;
  },
}));

const EXISTING_LINE: GeoJSONFeatureCollection = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      geometry: {
        type: 'LineString',
        coordinates: [
          [149.1, -35.2],
          [149.2, -35.3],
        ],
      },
      properties: null,
    },
  ],
};

describe('MapWrapper', () => {
  it('saves null rather than undefined when confirming an empty location selection', async () => {
    const setFeatures = vi.fn();

    render(
      <MapWrapper
        config={{
          mapSource: 'osm',
          mapSourceKey: '',
          mapStyle: 'openstreetmap',
        }}
        label="Select Line"
        featureType="LineString"
        features={EXISTING_LINE}
        zoom={14}
        center={[149.1, -35.2]}
        setFeatures={setFeatures}
        setNoPermission={vi.fn()}
        isLocationSelected={true}
      />
    );

    // Open the edit-location dialog.
    const editTrigger = document.getElementById('edit-location-container');
    expect(editTrigger).not.toBeNull();
    fireEvent.click(editTrigger!);

    // Clear the existing feature, then click Save -> triggers empty-selection confirm dialog.
    fireEvent.click(await screen.findByRole('button', {name: 'Clear'}));
    fireEvent.click(screen.getByRole('button', {name: 'Save'}));

    // Confirm saving empty selection.
    expect(
      await screen.findByText(
        /Are you sure you want to save an empty location selection/i
      )
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', {name: 'Confirm'}));

    expect(setFeatures).toHaveBeenCalledTimes(1);
    expect(setFeatures).toHaveBeenCalledWith(null, 'save');
  });
});
