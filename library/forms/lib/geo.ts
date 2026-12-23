// SPDX-License-Identifier: Apache-2.0
const EARTH_RADIUS_METERS = 6371000;

/** Converts degrees to radians. */
export const toRadians = (degrees: number) => (degrees * Math.PI) / 180;

/** Great-circle distance in meters between two WGS84 points. */
export function haversineMeters(
  lon1: number,
  lat1: number,
  lon2: number,
  lat2: number
): number {
  const dPhi = toRadians(lat2 - lat1);
  const dLambda = toRadians(lon2 - lon1);
  const a =
    Math.sin(dPhi / 2) ** 2 +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLambda / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(a)));
}
