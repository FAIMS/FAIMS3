// SPDX-License-Identifier: Apache-2.0
/**
 * Layer 2 — designer-only ENV schema (consumed by the Control Centre designer).
 * All are optional with safe defaults.
 */
import {z} from 'zod';
import {boolWithDefault, intWithDefault} from '../env-coercion.js';
import {GpsTrackMaxPointsSchema, SHARED_DEFAULTS} from '../shared-schemas.js';

/** Designer `import.meta.env` schema. */
export const DesignerEnvSchema = z
  .object({
    VITE_TEMPLATE_PROTECTIONS: boolWithDefault(false),
    VITE_ENABLE_PLANS_IN_DESIGNER: boolWithDefault(true),
    VITE_GPS_TRACK_MAX_POINTS: intWithDefault(
      SHARED_DEFAULTS.gpsTrackMaxPoints
    ).pipe(GpsTrackMaxPointsSchema),
  })
  .strip();

/** Parsed designer environment variables. */
export type DesignerEnv = z.infer<typeof DesignerEnvSchema>;

/**
 * Parse designer-only Vite flags. All keys are optional with safe defaults.
 */
export function parseDesignerEnv(raw: Record<string, unknown>) {
  const env = DesignerEnvSchema.parse(raw);
  return {
    /** When true, lock fields that templates mark as protected. */
    templateProtections: env.VITE_TEMPLATE_PROTECTIONS,
    /** Allow adding a plan on templates that do not already have one. */
    enablePlansInDesigner: env.VITE_ENABLE_PLANS_IN_DESIGNER,
    /** Highest point limit an author can give a GPS track field. */
    gpsTrackMaxPoints: env.VITE_GPS_TRACK_MAX_POINTS,
  };
}

/** Designer flags produced by {@link parseDesignerEnv}. */
export type DesignerRuntimeConfig = ReturnType<typeof parseDesignerEnv>;
