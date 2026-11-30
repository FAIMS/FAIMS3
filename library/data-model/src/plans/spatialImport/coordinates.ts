// SPDX-License-Identifier: Apache-2.0
/**
 * @file Coordinate checks for spatial imports. Plan geometry is stored and
 * drawn as WGS 84 longitude/latitude (EPSG:4326), as RFC 7946 GeoJSON and KML
 * both define it. The import runs in the browser without a projection
 * library, so a file in another coordinate system is refused with a clear
 * reason rather than plotted in the wrong place. (Map layers, by contrast, go
 * through GDAL on the spatial worker, which reprojects; see MapLayers.md.)
 */

/** Whether a position is a plausible [longitude, latitude]. */
export const isLonLatPosition = (position: readonly number[]): boolean =>
  position.length >= 2 &&
  Number.isFinite(position[0]) &&
  Number.isFinite(position[1]) &&
  Math.abs(position[0]) <= 180 &&
  Math.abs(position[1]) <= 90;

/** Visit every numeric position in a raw GeoJSON-shaped geometry. */
const forEachPosition = (
  geometry: unknown,
  visit: (position: number[]) => boolean | void
): boolean => {
  const walk = (value: unknown): boolean => {
    if (!Array.isArray(value)) return false;
    if (value.length > 0 && typeof value[0] === 'number') {
      return visit(value as number[]) === true;
    }
    return value.some(walk);
  };
  if (typeof geometry !== 'object' || geometry === null) return false;
  const {coordinates, geometries} = geometry as {
    coordinates?: unknown;
    geometries?: unknown;
  };
  if (walk(coordinates)) return true;
  return (
    Array.isArray(geometries) &&
    geometries.some(member => forEachPosition(member, visit))
  );
};

/** The first position of a geometry that is not longitude/latitude, if any. */
export const firstNonLonLatPosition = (
  geometry: unknown
): number[] | undefined => {
  let found: number[] | undefined;
  forEachPosition(geometry, position => {
    if (!isLonLatPosition(position)) {
      found = position;
      return true;
    }
    return false;
  });
  return found;
};

/** How many positions a geometry holds, for the import's size limit. */
export const countPositions = (geometry: unknown): number => {
  let count = 0;
  forEachPosition(geometry, () => {
    count += 1;
  });
  return count;
};

/** The message for a geometry whose coordinates are not longitude/latitude. */
export const nonLonLatMessage = (position: number[]): string =>
  `Coordinates (${position.slice(0, 2).join(', ')}) are not longitude/latitude. ` +
  'The file may use a projected coordinate system; export it as WGS 84 (EPSG:4326)';

/**
 * Names a legacy GeoJSON `crs` member may carry that still mean WGS 84
 * longitude/latitude, in either axis-order spelling GDAL writes.
 */
const WGS84_CRS_NAMES = new Set(
  [
    'urn:ogc:def:crs:OGC:1.3:CRS84',
    'urn:ogc:def:crs:OGC::CRS84',
    'urn:ogc:def:crs:EPSG::4326',
    'urn:ogc:def:crs:EPSG:4326',
    'EPSG:4326',
    'CRS84',
  ].map(name => name.toLowerCase())
);

/**
 * The CRS a GeoJSON object's legacy (pre-RFC 7946) `crs` member names, when
 * it names something other than WGS 84; undefined when absent or WGS 84.
 */
export const nonWgs84GeoJsonCrs = (source: unknown): string | undefined => {
  if (typeof source !== 'object' || source === null) return undefined;
  const crs = (source as {crs?: unknown}).crs;
  if (crs === undefined || crs === null) return undefined;
  const name = (crs as {properties?: {name?: unknown}}).properties?.name;
  if (typeof name !== 'string') return 'an unrecognised coordinate system';
  return WGS84_CRS_NAMES.has(name.trim().toLowerCase()) ? undefined : name;
};
