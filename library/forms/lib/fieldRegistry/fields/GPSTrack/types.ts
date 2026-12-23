// SPDX-License-Identifier: Apache-2.0
import {BaseFieldParametersSchema} from '@faims3/data-model';
import {z} from 'zod';
import {FullFieldProps} from '../../../formModule/types';

// ============================================================================
// Component Parameters Schema (shared with Designer)
// ============================================================================

export const DEFAULT_GPS_REFRESH_RATE_SECONDS = 5;
export const DEFAULT_GPS_SAVE_INTERVAL_SECONDS = 30;
export const DEFAULT_GPS_MIN_DISTANCE_METERS = 0;
export const DEFAULT_GPS_TIMEOUT_MS = 10000;
export const MIN_GPS_REFRESH_RATE_SECONDS = 1;
export const MAX_GPS_REFRESH_RATE_SECONDS = 3600;
export const MIN_GPS_SAVE_INTERVAL_SECONDS = 5;
export const MAX_GPS_SAVE_INTERVAL_SECONDS = 3600;
/** 8 hours at the default refresh rate. */
export const DEFAULT_GPS_MAX_POINTS = 5760;
export const MIN_GPS_MAX_POINTS = 10;
/**
 * The most any deployment can allow (`GPS_TRACK_MAX_POINTS_CEILING` in
 * build-config). Each deployment sets its own, usually lower, cap.
 */
export const MAX_GPS_MAX_POINTS = 150_000;

/** Settings an author can give a GPSTrack field. */
export const GPSTrackPropsSchema = BaseFieldParametersSchema.extend({
  buttonLabelText: z.string().optional(),
  /** GPS sampling interval in seconds. */
  refreshRateSeconds: z
    .number()
    .min(MIN_GPS_REFRESH_RATE_SECONDS)
    .max(MAX_GPS_REFRESH_RATE_SECONDS)
    .optional()
    .default(DEFAULT_GPS_REFRESH_RATE_SECONDS),
  /** How often the track is committed to record storage for real-time sync (seconds). */
  saveIntervalSeconds: z
    .number()
    .min(MIN_GPS_SAVE_INTERVAL_SECONDS)
    .max(MAX_GPS_SAVE_INTERVAL_SECONDS)
    .optional()
    .default(DEFAULT_GPS_SAVE_INTERVAL_SECONDS),
  /** Request high-accuracy GPS readings. */
  enableHighAccuracy: z.boolean().optional().default(true),
  /** Minimum movement in meters from the last recorded point before adding a new sample. */
  minDistanceMeters: z
    .number()
    .min(0)
    .optional()
    .default(DEFAULT_GPS_MIN_DISTANCE_METERS),
  /** Most points a track can hold. Recording stops when it gets there. */
  maxPoints: z
    .number()
    .int()
    .min(MIN_GPS_MAX_POINTS)
    .max(MAX_GPS_MAX_POINTS)
    .optional()
    .default(DEFAULT_GPS_MAX_POINTS),
  /** Geolocation per-sample timeout in milliseconds. */
  timeout: z.number().positive().optional().default(DEFAULT_GPS_TIMEOUT_MS),
});

export type GPSTrackFieldProps = z.infer<typeof GPSTrackPropsSchema>;
export type GPSTrackComponentProps = GPSTrackFieldProps & FullFieldProps;

// ============================================================================
// GeoJSON Value Schema
// ============================================================================

/** One recorded GPS fix. `timestamp` is in epoch milliseconds, distances in meters. */
export const GPSTrackSampleSchema = z.object({
  timestamp: z.number(),
  longitude: z.number(),
  latitude: z.number(),
  altitude: z.number().nullable(),
  accuracy: z.number(),
  altitude_accuracy: z.number().nullable(),
  speed: z.number().nullable(),
  heading: z.number().nullable(),
});

export type GPSTrackSample = z.infer<typeof GPSTrackSampleSchema>;

const CoordinatePairSchema = z.tuple([z.number(), z.number()]);

/** A `Point` while the track has one sample, then a `LineString`. */
export const GPSTrackGeometrySchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('Point'),
    coordinates: CoordinatePairSchema,
  }),
  z.object({
    type: z.literal('LineString'),
    coordinates: z.array(CoordinatePairSchema).min(2),
  }),
]);

/** Track summary, plus every sample in full as `points`. */
export const GPSTrackPropertiesSchema = z.object({
  startedAt: z.string(),
  updatedAt: z.string(),
  pointCount: z.number().int().min(1),
  refreshRateSeconds: z.number().positive(),
  saveIntervalSeconds: z.number().positive(),
  totalDistanceMeters: z.number().min(0),
  points: z.array(GPSTrackSampleSchema).min(1),
});

/**
 * The field's stored value: the whole track as one GeoJSON Feature. Defines the
 * type only; forms use the quicker `StoredTrackSchema` to validate.
 */
export const GPSTrackFeatureSchema = z.object({
  type: z.literal('Feature'),
  geometry: GPSTrackGeometrySchema,
  properties: GPSTrackPropertiesSchema,
});

export type GPSTrackFeature = z.infer<typeof GPSTrackFeatureSchema>;

// ============================================================================
// Background Task Metadata
// ============================================================================

/** Live state that a tracking task publishes for the field to display. */
export interface GPSTrackTaskMeta {
  isPaused: boolean;
  isSaving: boolean;
  pointCount: number;
  totalDistanceMeters: number;
  lastAccuracyMeters: number | null;
  lastSampleAt: number | null;
  lastSavedAt: number | null;
  unsavedPoints: number;
  permissionError: boolean;
}
