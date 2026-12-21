// SPDX-License-Identifier: Apache-2.0

import {normalizeHeading} from '../../../components/maps/heading';

export const DEFAULT_BEARING_PRECISION = 0;
export const MIN_BEARING_PRECISION = 0;
export const MAX_BEARING_PRECISION = 3;

const CARDINALS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

const CARDINAL_LABELS = [
  'North',
  'North-East',
  'East',
  'South-East',
  'South',
  'South-West',
  'West',
  'North-West',
] as const;

/** Clamp precision to an integer in [0, 3], defaulting to 0 decimal places. */
export function resolveBearingPrecision(precision?: number): number {
  if (typeof precision !== 'number' || !Number.isFinite(precision)) {
    return DEFAULT_BEARING_PRECISION;
  }
  return Math.min(
    MAX_BEARING_PRECISION,
    Math.max(MIN_BEARING_PRECISION, Math.floor(precision))
  );
}

/**
 * Normalize a bearing into [0, 360) and round to `precision` decimal places.
 * Values that round up to 360 wrap cleanly to 0.
 */
export function roundBearing(degrees: number, precision: number): number {
  const p = resolveBearingPrecision(precision);
  const normalized = normalizeHeading(degrees);
  const factor = 10 ** p;
  const rounded = Math.round(normalized * factor) / factor;
  if (rounded >= 360 || Object.is(rounded, -0)) {
    return 0;
  }
  return rounded;
}

/** Return the 8-point cardinal abbreviation for a bearing in degrees (e.g. "SE"). */
export function bearingToCardinal(degrees: number): string {
  const normalized = normalizeHeading(degrees);
  const index = Math.round(normalized / 45) % CARDINALS.length;
  return CARDINALS[index];
}

/** Return the 8-point word-based direction for a bearing in degrees (e.g. "South-East"). */
export function bearingToCardinalLabel(degrees: number): string {
  const normalized = normalizeHeading(degrees);
  const index = Math.round(normalized / 45) % CARDINAL_LABELS.length;
  return CARDINAL_LABELS[index];
}

/** Format a numeric bearing with fixed decimal places and degree symbol. */
export function formatBearing(degrees: number, precision: number): string {
  const p = resolveBearingPrecision(precision);
  const rounded = roundBearing(degrees, p);
  return `${rounded.toFixed(p)}°`;
}

/** Format a bearing with both degree value and cardinal direction (e.g. "142.5° SE"). */
export function formatBearingWithCardinal(
  degrees: number,
  precision: number
): string {
  return `${formatBearing(degrees, precision)} ${bearingToCardinal(degrees)}`;
}

export type ManualBearingParseResult =
  | {valid: true; value: number}
  | {valid: false; error: string};

/**
 * Validate and parse a manually entered compass bearing (0–360°).
 * Accepts 360 and normalizes it to 0 (North).
 */
export function parseManualBearing(
  raw: string,
  precision: number
): ManualBearingParseResult {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return {valid: false, error: 'Enter a bearing between 0 and 360'};
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    return {valid: false, error: 'Enter a valid number between 0 and 360'};
  }
  if (parsed < 0 || parsed > 360) {
    return {valid: false, error: 'Bearing must be between 0 and 360'};
  }
  return {valid: true, value: roundBearing(parsed, precision)};
}

/** Format a stored bearing number for the read-only DataView renderer. */
export function formatBearingViewValue(
  value: unknown,
  precision?: number
): string | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return null;
  }
  const normalized = normalizeHeading(numeric);
  const degreeText =
    precision !== undefined
      ? formatBearing(normalized, precision)
      : `${normalized}°`;
  return `${degreeText} (${bearingToCardinalLabel(normalized)})`;
}
