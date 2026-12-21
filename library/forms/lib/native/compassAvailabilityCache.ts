// SPDX-License-Identifier: Apache-2.0

import {
  type AndroidCompassSensorAvailability,
  getAndroidCompassSensorAvailability,
} from './androidCompassSensors';
import {getIOSCompassAvailability} from './iosCompassAvailability';

type IOSCompassAvailability = Awaited<
  ReturnType<typeof getIOSCompassAvailability>
>;

// Sensor hardware does not change while the app is running.
let androidSensorAvailabilityPromise: Promise<AndroidCompassSensorAvailability> | null =
  null;
let iosCompassAvailabilityPromise: Promise<IOSCompassAvailability> | null =
  null;

/**
 * Cached Android compass sensor availability check.
 * Rejections are not cached so subsequent callers can retry.
 */
export function getCachedAndroidCompassSensorAvailability(): Promise<AndroidCompassSensorAvailability> {
  const availabilityPromise =
    androidSensorAvailabilityPromise ??
    (androidSensorAvailabilityPromise = getAndroidCompassSensorAvailability());

  return availabilityPromise.catch(error => {
    if (androidSensorAvailabilityPromise === availabilityPromise) {
      androidSensorAvailabilityPromise = null;
    }
    throw error;
  });
}

/**
 * Cached iOS compass availability check.
 * Rejections are not cached so subsequent callers can retry.
 */
export function getCachedIOSCompassAvailability(): Promise<IOSCompassAvailability> {
  const availabilityPromise =
    iosCompassAvailabilityPromise ??
    (iosCompassAvailabilityPromise = getIOSCompassAvailability());

  return availabilityPromise.catch(error => {
    if (iosCompassAvailabilityPromise === availabilityPromise) {
      iosCompassAvailabilityPromise = null;
    }
    throw error;
  });
}

/** Reset module-level native sensor availability caches (for unit tests only). */
export function resetNativeCompassAvailabilityCacheForTests(): void {
  androidSensorAvailabilityPromise = null;
  iosCompassAvailabilityPromise = null;
}
