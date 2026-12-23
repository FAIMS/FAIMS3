// SPDX-License-Identifier: Apache-2.0
import Map from 'ol/Map';
import View from 'ol/View';
import GeoJSON from 'ol/format/GeoJSON';
import VectorLayer from 'ol/layer/Vector';
import 'ol/ol.css';
import VectorSource from 'ol/source/Vector';
import {Circle as CircleStyle, Fill, Stroke, Style} from 'ol/style';
import React, {useEffect, useMemo, useRef, useState} from 'react';
import {createTileStore} from './tileDB/TileStore';
import {
  GeoJSONFeatureOrCollection,
  GeoJSONFeatureOrCollectionSchema,
  MapConfig,
} from './types';
import {logError} from '../../logging';

/**
 * Extracts and validates GeoJSON geometry from the field value
 * @param value - The raw field value that should contain GeoJSON
 * @returns A valid GeoJSON object or null if invalid
 */
const extractGeoJSON = (value: any): GeoJSONFeatureOrCollection | undefined => {
  try {
    // If it's already an object, use it directly
    if (typeof value === 'object' && value !== undefined && value !== null) {
      return GeoJSONFeatureOrCollectionSchema.parse(value);
    }
    // If it's a string, try to parse it
    if (typeof value === 'string') {
      return GeoJSONFeatureOrCollectionSchema.parse(JSON.parse(value));
    }
    return undefined;
  } catch (e) {
    logError(new Error('Failed to parse GeoJSON:'), {error: e});
    return undefined;
  }
};

/**
 * Creates a style for vector features with enhanced visibility
 */
const createFeatureStyle = () => {
  return new Style({
    // Style for point geometries
    image: new CircleStyle({
      radius: 8,
      fill: new Fill({
        color: 'rgba(255, 69, 0, 0.8)', // Bright orange-red with opacity
      }),
      stroke: new Stroke({
        color: '#fff',
        width: 2,
      }),
    }),
    // Style for line geometries
    stroke: new Stroke({
      color: 'rgba(255, 69, 0, 0.9)',
      width: 3,
    }),
    // Style for polygon geometries
    fill: new Fill({
      color: 'rgba(255, 69, 0, 0.2)',
    }),
  });
};

interface MapPreviewProps {
  config: MapConfig;
  value: any;
}

/**
 * MapPreview component that displays GeoJSON data on an OpenLayers map
 */
export const MapPreview: React.FC<MapPreviewProps> = ({config, value}) => {
  const hasValue = value !== undefined && value !== null;
  const geoJSON = useMemo(() => extractGeoJSON(value), [value]);

  // Nothing to show or complain about if there is no response, as in a preview
  if (!hasValue) {
    return null;
  }

  if (!geoJSON) {
    return (
      <div style={{padding: '10px', color: '#666'}}>
        No valid GeoJSON data to display
      </div>
    );
  }

  return <GeoJSONMap geoJSON={geoJSON} config={config} />;
};

/**
 * The map itself. Kept for as long as it is on screen, and only its features
 * replaced: a GPS track changes with every save, and each map holds on to a
 * drawing context and tiles.
 */
const GeoJSONMap: React.FC<{
  geoJSON: GeoJSONFeatureOrCollection;
  config: MapConfig;
}> = ({geoJSON, config}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<Map | null>(null);
  const [vectorSource] = useState(() => new VectorSource());

  useEffect(() => {
    const map = new Map({
      target: containerRef.current!,
      layers: [
        createTileStore(config).getTileLayer(),
        new VectorLayer({source: vectorSource, style: createFeatureStyle()}),
      ],
      view: new View({
        center: [0, 0],
        zoom: 2,
      }),
      controls: [],
      interactions: [],
    });
    mapRef.current = map;

    return () => {
      mapRef.current = null;
      // Disposing of a map leaves its layers listening to it
      map.setLayers([]);
      map.dispose();
    };
    // The map settings are fixed for as long as the app is open
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // After the effect above, so that there is a map to fit
  useEffect(() => {
    vectorSource.clear();
    vectorSource.addFeatures(
      new GeoJSON().readFeatures(geoJSON, {
        // data source
        dataProjection: 'EPSG:4326',
        // map
        featureProjection: 'EPSG:3857',
      })
    );
    // Fit the view to the geometry extent if features exist
    const extent = vectorSource.getExtent();
    if (extent && extent.every(coord => isFinite(coord))) {
      mapRef.current?.getView().fit(extent, {
        padding: [50, 50, 50, 50],
        maxZoom: 16,
      });
    }
  }, [geoJSON, vectorSource]);

  return (
    <div
      ref={containerRef}
      style={{
        width: '100%',
        height: '250px',
        border: '1px solid #ccc',
        borderRadius: '4px',
        position: 'relative',
        flexShrink: 0,
        minHeight: '200px',
      }}
    />
  );
};
