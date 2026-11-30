// SPDX-License-Identifier: Apache-2.0
/**
 * @file GeoJSON adapter: a FeatureCollection with one Feature per planned
 * entry, given as file text or an already-parsed JSON value. Geometry is
 * passed on unvalidated; the explode stage checks it. A legacy `crs` member
 * naming anything but WGS 84 is refused, since nothing here reprojects.
 */
import z from 'zod';
import {nonWgs84GeoJsonCrs} from '../coordinates';
import type {SpatialFormatAdapter} from '../types';

const featureSchema = z.object({
  type: z.literal('Feature'),
  geometry: z.unknown(),
  properties: z.record(z.string(), z.unknown()).nullable().optional(),
});

const featureCollectionSchema = z.object({
  type: z.literal('FeatureCollection'),
  features: z.array(featureSchema),
});

/** GeoJSON format adapter: FeatureCollection text or parsed JSON to normalised features. */
export const geoJsonAdapter: SpatialFormatAdapter = {
  format: 'geojson',
  label: 'GeoJSON',
  accept: ['.geojson', '.json', 'application/geo+json', 'application/json'],
  parse: input => {
    let source = input;
    if (typeof input === 'string') {
      try {
        source = JSON.parse(input);
      } catch {
        return {ok: false, message: 'The file is not valid JSON'};
      }
    }
    if (
      typeof source === 'object' &&
      source !== null &&
      (source as {type?: unknown}).type === 'Feature'
    ) {
      return {
        ok: false,
        message:
          'The file holds a single Feature; a FeatureCollection with one feature per planned record is needed',
      };
    }
    const declaredCrs = nonWgs84GeoJsonCrs(source);
    if (declaredCrs) {
      return {
        ok: false,
        message: `The file declares its coordinates in ${declaredCrs}; export it as WGS 84 (EPSG:4326) GeoJSON`,
      };
    }
    const result = featureCollectionSchema.safeParse(source);
    if (!result.success) {
      return {
        ok: false,
        message: 'The file is not a GeoJSON FeatureCollection',
      };
    }
    if (result.data.features.length === 0) {
      return {ok: false, message: 'The FeatureCollection has no features'};
    }
    return {
      ok: true,
      features: result.data.features.map((feature, index) => ({
        index,
        geometry: feature.geometry,
        properties: feature.properties ?? {},
      })),
    };
  },
};
