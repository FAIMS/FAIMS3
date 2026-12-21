// SPDX-License-Identifier: Apache-2.0

import {Capacitor} from '@capacitor/core';
import {useEffect, useState} from 'react';
import {isFiniteHeading} from '../components/maps/heading';
import {
  headingFromDeviceOrientation,
  screenOrientationAngle,
} from '../components/maps/webHeading';
import {logWarn} from '../logging';
import {getAndroidCompassSensorAvailability} from '../native/androidCompassSensors';
import {getIOSCompassAvailability} from '../native/iosCompassAvailability';

export type CompassAvailability = 'checking' | 'available' | 'unavailable';

/** How long to wait for a web DeviceOrientationEvent during passive probing. */
export const WEB_COMPASS_PROBE_TIMEOUT_MS = 600;

type DeviceOrientationEventWithPermission = typeof DeviceOrientationEvent & {
  requestPermission?: () => Promise<PermissionState>;
};

/**
 * Request browser compass permission from a user gesture (iOS Safari).
 * Returns 'not-required' when the platform/browser does not require a prompt.
 */
export async function requestWebCompassPermission(): Promise<
  'granted' | 'denied' | 'not-required'
> {
  if (Capacitor.getPlatform() !== 'web' || typeof window === 'undefined') {
    return 'not-required';
  }

  const OrientationEvent = window.DeviceOrientationEvent as
    | DeviceOrientationEventWithPermission
    | undefined;

  if (typeof OrientationEvent?.requestPermission !== 'function') {
    return 'not-required';
  }

  try {
    const state = await OrientationEvent.requestPermission();
    return state === 'granted' ? 'granted' : 'denied';
  } catch (error: unknown) {
    logWarn('Failed to request device orientation permission:', error);
    return 'denied';
  }
}

/**
 * Determine whether the current device has a hardware compass without
 * keeping sensor listeners active while idle.
 */
export function useCompassAvailability(): CompassAvailability {
  const platform = Capacitor.getPlatform();
  const [availability, setAvailability] =
    useState<CompassAvailability>('checking');

  useEffect(() => {
    let cancelled = false;
    let cleanupWeb: (() => void) | undefined;

    const resolve = (status: Exclude<CompassAvailability, 'checking'>) => {
      if (!cancelled) {
        setAvailability(status);
      }
    };

    if (platform === 'android') {
      void getAndroidCompassSensorAvailability()
        .then(result => {
          resolve(
            result.accelerometerAvailable && result.magneticFieldAvailable
              ? 'available'
              : 'unavailable'
          );
        })
        .catch(error => {
          logWarn(
            'Failed to check Android compass sensor availability; assuming available:',
            error
          );
          resolve('available');
        });
    } else if (platform === 'ios') {
      void getIOSCompassAvailability()
        .then(result => {
          resolve(result.headingAvailable ? 'available' : 'unavailable');
        })
        .catch(error => {
          logWarn(
            'Failed to check iOS compass availability; assuming available:',
            error
          );
          resolve('available');
        });
    } else if (platform === 'web') {
      if (
        typeof window === 'undefined' ||
        !('DeviceOrientationEvent' in window)
      ) {
        resolve('unavailable');
      } else {
        const OrientationEvent = window.DeviceOrientationEvent as
          | DeviceOrientationEventWithPermission
          | undefined;

        // iOS Safari only delivers events after a user-gesture permission prompt.
        if (typeof OrientationEvent?.requestPermission === 'function') {
          resolve('available');
        } else {
          let settled = false;
          const finish = (status: 'available' | 'unavailable') => {
            if (settled) {
              return;
            }
            settled = true;
            window.clearTimeout(timer);
            window.removeEventListener(
              'deviceorientationabsolute',
              handleOrientation,
              true
            );
            window.removeEventListener(
              'deviceorientation',
              handleOrientation,
              true
            );
            resolve(status);
          };

          const handleOrientation = (event: DeviceOrientationEvent) => {
            const heading = headingFromDeviceOrientation(
              event,
              screenOrientationAngle()
            );
            if (isFiniteHeading(heading)) {
              finish('available');
            }
          };

          const timer = window.setTimeout(
            () => finish('unavailable'),
            WEB_COMPASS_PROBE_TIMEOUT_MS
          );

          window.addEventListener(
            'deviceorientationabsolute',
            handleOrientation,
            true
          );
          window.addEventListener('deviceorientation', handleOrientation, true);

          cleanupWeb = () => {
            if (!settled) {
              settled = true;
              window.clearTimeout(timer);
              window.removeEventListener(
                'deviceorientationabsolute',
                handleOrientation,
                true
              );
              window.removeEventListener(
                'deviceorientation',
                handleOrientation,
                true
              );
            }
          };
        }
      }
    } else {
      resolve('unavailable');
    }

    return () => {
      cancelled = true;
      cleanupWeb?.();
    };
  }, [platform]);

  return availability;
}
