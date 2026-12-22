// SPDX-License-Identifier: Apache-2.0
import {z} from 'zod';

/** How a compass bearing was captured. */
export const BearingSourceSchema = z.enum(['manual', 'device-compass']);
export type BearingSource = z.infer<typeof BearingSourceSchema>;

/**
 * North reference type stored with a compass bearing. Manually entered bearings
 * are `unknown`, because the user is not asked which north they measured from.
 */
export const BearingTypeSchema = z.enum(['magnetic', 'true', 'unknown']);
export type BearingType = z.infer<typeof BearingTypeSchema>;

/** Structured JSON payload stored by the TakeBearing field. */
export const BearingValueSchema = z.object({
  value: z
    .number({
      error: 'Please enter a valid bearing between 0 and 360',
    })
    .min(0, {message: 'Bearing must be between 0 and 360'})
    .max(360, {message: 'Bearing must be between 0 and 360'}),
  source: BearingSourceSchema,
  type: BearingTypeSchema,
});
export type BearingValue = z.infer<typeof BearingValueSchema>;

/**
 * Extract the numeric bearing in degrees from a stored `BearingValue` JSON
 * object. Returns `null` when absent or invalid.
 */
export function extractBearingNumber(raw: unknown): number | null {
  const parsed = BearingValueSchema.safeParse(raw);
  return parsed.success ? parsed.data.value : null;
}
