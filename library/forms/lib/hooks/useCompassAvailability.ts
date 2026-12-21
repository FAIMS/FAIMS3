// SPDX-License-Identifier: Apache-2.0

import {Capacitor} from '@capacitor/core';
import {useEffect, useState, useSyncExternalStore} from 'react';
import {
  hasWebCompassPermissionPrompt,
  requestWebOrientationPermission,
  subscribeWebOrientationHeading,
} from '../components/maps/webHeading';
import {logWarn} from '../logging';
import {
  getCachedAndroidCompassSensorAvailability,
  getCachedIOSCompassAvailability,
  resetNativeCompassAvailabilityCacheForTests,
} from '../native/compassAvailabilityCache';

export type CompassAvailability = 'checking' | 'available' | 'unavailable';
export type ResolvedCompassAvailability = Exclude<
  CompassAvailability,
  'checking'
>;

/**
 * Why live capture is not usable right now on a device that has a compass.
 * Unlike missing hardware, both can change at any time, so never persist them.
 */
export type CompassCaptureFallback = 'permission-denied' | 'no-signal';

/** localStorage key for caching whether this device has a hardware compass. */
export const COMPASS_AVAILABILITY_STORAGE_KEY = 'faims_compass_availability';

/** How long to wait for a web DeviceOrientationEvent during passive probing. */
export const WEB_COMPASS_PROBE_TIMEOUT_MS = 600;

type AvailabilityListener = (status: ResolvedCompassAvailability) => void;

// Shared in-memory cache + listeners so all mounted TakeBearing fields stay in
// sync immediately (including in private browsing where localStorage may fail)
// and the background probe runs once per session instead of once per field.
let inMemoryAvailability: ResolvedCompassAvailability | null = null;
let sessionProbeStarted = false;
const availabilityListeners = new Set<AvailabilityListener>();

// Shared by all fields for this app session only, so that one denied prompt or
// silent sensor does not make every field repeat the wait.
let captureFallback: CompassCaptureFallback | null = null;
const captureFallbackListeners = new Set<() => void>();

/** Reset module-level availability state (for unit tests only). */
export function resetCompassAvailabilityStateForTests(): void {
  inMemoryAvailability = null;
  sessionProbeStarted = false;
  availabilityListeners.clear();
  captureFallback = null;
  captureFallbackListeners.clear();
  resetNativeCompassAvailabilityCacheForTests();
}

/** Read cached compass availability from memory or localStorage, or null if absent. */
export function readCachedCompassAvailability(): ResolvedCompassAvailability | null {
  if (inMemoryAvailability !== null) {
    return inMemoryAvailability;
  }
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null;
    }
    const stored = window.localStorage.getItem(
      COMPASS_AVAILABILITY_STORAGE_KEY
    );
    if (stored === 'available' || stored === 'unavailable') {
      inMemoryAvailability = stored;
      return stored;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Persist compass availability to localStorage and notify all mounted hooks.
 * Record hardware capability only; use `setCompassCaptureFallback` for denied
 * permission or a missing signal.
 */
export function writeCachedCompassAvailability(
  status: ResolvedCompassAvailability
): void {
  inMemoryAvailability = status;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(COMPASS_AVAILABILITY_STORAGE_KEY, status);
    }
  } catch {
    // Ignore storage errors (e.g. private browsing / disabled storage).
  }
  for (const listener of availabilityListeners) {
    listener(status);
  }
}

/** Set or clear (null) the session-only reason live capture is not usable. */
export function setCompassCaptureFallback(
  fallback: CompassCaptureFallback | null
): void {
  if (captureFallback === fallback) {
    return;
  }
  captureFallback = fallback;
  for (const listener of captureFallbackListeners) {
    listener();
  }
}

function subscribeCaptureFallback(listener: () => void): () => void {
  captureFallbackListeners.add(listener);
  return () => {
    captureFallbackListeners.delete(listener);
  };
}

const getCaptureFallback = () => captureFallback;

/** Read the session-only capture fallback shared by all mounted fields. */
export function useCompassCaptureFallback(): CompassCaptureFallback | null {
  return useSyncExternalStore(
    subscribeCaptureFallback,
    getCaptureFallback,
    getCaptureFallback
  );
}

/**
 * Request browser compass permission from a user gesture (iOS Safari).
 * Returns 'not-required' when the platform/browser does not require a prompt.
 */
export async function requestWebCompassPermission(): Promise<
  'granted' | 'denied' | 'not-required'
> {
  if (Capacitor.getPlatform() !== 'web') {
    return 'not-required';
  }
  const result = await requestWebOrientationPermission();
  return result === 'error' ? 'denied' : result;
}

/**
 * Run a single background probe for the current platform and broadcast the
 * result to all mounted `useCompassAvailability()` hooks.
 *
 * The probe always runs, even when `cached` is `'unavailable'`: it is cheap,
 * never prompts, and lets a stale cached value correct itself. The cached value
 * only decides what to show until it finishes, and is kept if it fails.
 */
function runBackgroundCompassProbe(
  platform: string,
  cached: ResolvedCompassAvailability | null
): void {
  if (platform === 'android') {
    void getCachedAndroidCompassSensorAvailability()
      .then(result => {
        writeCachedCompassAvailability(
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
        if (cached === null) {
          writeCachedCompassAvailability('available');
        }
      });
    return;
  }

  if (platform === 'ios') {
    void getCachedIOSCompassAvailability()
      .then(result => {
        writeCachedCompassAvailability(
          result.headingAvailable ? 'available' : 'unavailable'
        );
      })
      .catch(error => {
        logWarn(
          'Failed to check iOS compass availability; assuming available:',
          error
        );
        if (cached === null) {
          writeCachedCompassAvailability('available');
        }
      });
    return;
  }

  if (platform === 'web') {
    if (
      typeof window === 'undefined' ||
      !('DeviceOrientationEvent' in window)
    ) {
      writeCachedCompassAvailability('unavailable');
      return;
    }

    // iOS Safari only delivers events after a user-gesture permission prompt,
    // so we cannot probe passively. Assume available until capture is tried.
    if (hasWebCompassPermissionPrompt()) {
      writeCachedCompassAvailability('available');
      return;
    }

    let settled = false;
    let unsubscribe: (() => void) | undefined;
    const finish = (status: ResolvedCompassAvailability) => {
      if (settled) {
        return;
      }
      settled = true;
      window.clearTimeout(timer);
      unsubscribe?.();
      writeCachedCompassAvailability(status);
    };

    const timer = window.setTimeout(
      () => finish('unavailable'),
      WEB_COMPASS_PROBE_TIMEOUT_MS
    );

    unsubscribe = subscribeWebOrientationHeading(() => finish('available'));
    return;
  }

  writeCachedCompassAvailability('unavailable');
}

/**
 * Determine whether the current device has a hardware compass without
 * keeping sensor listeners active while idle.
 *
 * Reads the cached localStorage/in-memory value immediately on mount and runs
 * a single deduplicated background probe per session. Updates from any field
 * propagate immediately to all mounted fields.
 */
export function useCompassAvailability(): CompassAvailability {
  const platform = Capacitor.getPlatform();
  const [availability, setAvailability] = useState<CompassAvailability>(
    () => readCachedCompassAvailability() ?? 'checking'
  );

  useEffect(() => {
    const handleUpdate: AvailabilityListener = status => {
      setAvailability(status);
    };
    availabilityListeners.add(handleUpdate);

    // Sync in case another field updated the cache between render and effect.
    const cached = readCachedCompassAvailability();
    if (cached !== null) {
      setAvailability(cached);
    }

    if (!sessionProbeStarted) {
      sessionProbeStarted = true;
      runBackgroundCompassProbe(platform, cached);
    }

    return () => {
      availabilityListeners.delete(handleUpdate);
    };
  }, [platform]);

  return availability;
}
