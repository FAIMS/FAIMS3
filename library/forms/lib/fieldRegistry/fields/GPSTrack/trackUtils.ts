// SPDX-License-Identifier: Apache-2.0
import {Position} from '@capacitor/geolocation';
import {haversineMeters} from '../../../geo';
import {GPSTrackFeature, GPSTrackSample, GPSTrackTaskMeta} from './types';

/** Distance in meters between two samples. */
export function sampleDistanceMeters(
  a: GPSTrackSample,
  b: GPSTrackSample
): number {
  return haversineMeters(a.longitude, a.latitude, b.longitude, b.latitude);
}

/**
 * Converts a Capacitor Geolocation `Position` into a serializable track sample.
 */
export function positionToTrackSample(position: Position): GPSTrackSample {
  const {coords, timestamp} = position;
  return {
    timestamp: timestamp ?? Date.now(),
    longitude: coords.longitude,
    latitude: coords.latitude,
    altitude: coords.altitude ?? null,
    accuracy: coords.accuracy,
    altitude_accuracy: coords.altitudeAccuracy ?? null,
    speed: coords.speed ?? null,
    heading: coords.heading ?? null,
  };
}

/**
 * Sums segment distances along a sequence of GPS samples in meters.
 */
export function computeTrackDistanceMeters(samples: GPSTrackSample[]): number {
  if (samples.length < 2) return 0;
  let total = 0;
  for (let i = 1; i < samples.length; i++) {
    total += sampleDistanceMeters(samples[i - 1], samples[i]);
  }
  return Math.round(total * 100) / 100;
}

/**
 * Returns whether a new GPS sample is a different fix from the previous one and
 * passes the optional minimum-distance filter.
 */
export function shouldAcceptSample(
  prevSample: GPSTrackSample | undefined,
  nextSample: GPSTrackSample,
  minDistanceMeters: number
): boolean {
  if (!prevSample) return true;
  // Fixes are shared between tracks, so the same one can come back
  if (nextSample.timestamp === prevSample.timestamp) return false;
  if (minDistanceMeters <= 0) return true;
  return sampleDistanceMeters(prevSample, nextSample) >= minDistanceMeters;
}

/**
 * Extracts previously recorded samples from a stored GPSTrack GeoJSON Feature.
 */
export function extractTrackSamples(
  feature: GPSTrackFeature | null | undefined
): GPSTrackSample[] {
  if (!feature || typeof feature !== 'object') {
    return [];
  }
  if (Array.isArray(feature.properties?.points)) {
    return [...feature.properties.points];
  }
  return [];
}

/**
 * Builds a valid RFC 7946 GeoJSON Feature (`Point` for 1 sample, `LineString`
 * for 2+ samples) so it renders and exports cleanly across GeoJSON, KML,
 * GeoPackage, MapPreview, and OverviewMap.
 */
export function buildGPSTrackGeoJSON(params: {
  samples: GPSTrackSample[];
  startedAt: string;
  updatedAt: string;
  refreshRateSeconds: number;
  saveIntervalSeconds: number;
  /** Worked out from the samples if not given */
  totalDistanceMeters?: number;
}): GPSTrackFeature | null {
  const {
    samples,
    startedAt,
    updatedAt,
    refreshRateSeconds,
    saveIntervalSeconds,
    totalDistanceMeters = computeTrackDistanceMeters(samples),
  } = params;

  if (samples.length === 0) {
    return null;
  }

  const coords: Array<[number, number]> = samples.map(s => [
    s.longitude,
    s.latitude,
  ]);

  const geometry =
    coords.length === 1
      ? {
          type: 'Point' as const,
          coordinates: coords[0],
        }
      : {
          type: 'LineString' as const,
          coordinates: coords,
        };

  return {
    type: 'Feature',
    geometry,
    properties: {
      startedAt,
      updatedAt,
      pointCount: samples.length,
      refreshRateSeconds,
      saveIntervalSeconds,
      totalDistanceMeters,
      points: samples.map(s => ({...s})),
    },
  };
}

/** Formats meters as `42 m` or `1.35 km`. */
export function formatDistance(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return '0 m';
  if (meters < 1000) {
    return `${Math.round(meters)} m`;
  }
  return `${(meters / 1000).toFixed(2)} km`;
}

/** How many points a track has when the user is warned about its limit. */
export function limitWarningPoints(maxPoints: number): number {
  return Math.floor(maxPoints * 0.9);
}

/** Formats seconds as `45 sec`, `48 min` or `1 hr 20 min`, rounding down. */
export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${Math.floor(seconds)} sec`;
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return [hours && `${hours} hr`, minutes % 60 && `${minutes % 60} min`]
    .filter(Boolean)
    .join(' ');
}

/** Formats a compact telemetry string for the global background task bar. */
export function formatTrackProgressLabel(meta: GPSTrackTaskMeta): string {
  const parts: string[] = [];
  if (meta.isPaused) {
    parts.push('Paused');
  }
  parts.push(`${meta.pointCount} pt${meta.pointCount === 1 ? '' : 's'}`);
  if (meta.totalDistanceMeters > 0) {
    parts.push(formatDistance(meta.totalDistanceMeters));
  }
  if (meta.lastAccuracyMeters !== null) {
    parts.push(`±${Math.round(meta.lastAccuracyMeters)}m`);
  }
  return parts.join(' · ');
}
