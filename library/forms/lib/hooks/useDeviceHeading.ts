// SPDX-License-Identifier: Apache-2.0

/*
 * Description:
 *   Subscribe to the device compass for the life of a mounted map.
 *
 *   Native (iOS/Android): @capgo/capacitor-compass. iOS CoreLocation
 *   reports true heading; Android accel+magnetometer reports magnetic
 *   heading. Android sensor access needs no extra permission; iOS heading
 *   uses the same location permission as GPS.
 *
 *   Web: DeviceOrientationEvent. iOS Safari only starts after
 *   `requestPermission()` from a user gesture — MapComponent calls
 *   `requestWebPermission` on pointer up. Desktop usually yields
 *   nothing; GPS heading remains the fallback.
 *
 *   Capgo start/stop is process-global, so maps share one ref-counted
 *   session. Unmount during `startListening()` still stops the sensors.
 *   Failures are non-fatal.
 */

import {Capacitor} from '@capacitor/core';
import {CapgoCompass} from '@capgo/capacitor-compass';
import {useCallback, useEffect, useRef, useState} from 'react';
import {
  type CompassReference,
  createHeadingSmoothingState,
  isFiniteHeading,
  signedHeadingDelta,
  smoothHeadingSample,
  type HeadingSmoothingState,
} from '../components/maps/heading';
import {
  requestWebOrientationPermission,
  subscribeWebOrientationHeading,
} from '../components/maps/webHeading';
import {
  getCachedAndroidCompassSensorAvailability,
  getCachedIOSCompassAvailability,
} from '../native/compassAvailabilityCache';
import {logWarn} from '../logging';

/** Clear Android compass data after this long without a valid sensor update. */
export const ANDROID_HEADING_STALE_AFTER_MS = 1500;
// Minimum heading change (in degrees) required to publish an update.
const HEADING_UPDATE_THRESHOLD_DEG = 0.1;
// Limit compass publishes to avoid excessive map renders.
const HEADING_MIN_PUBLISH_INTERVAL_MS = 33;

/**
 * Effectively turns off Capgo's native throttle (2 degrees / 100 ms by default),
 * because this hook does its own smoothing and rate limiting. With the default,
 * a phone held still sends nothing on Android, which the stale timer reads as a
 * dead sensor, and iOS can drop the last sample of a turn. Capgo treats 0 as
 * "use the default", so these are the smallest useful values.
 */
const NATIVE_COMPASS_OPTIONS = {minInterval: 1, minHeadingChange: 0.001};

/**
 * Compass startup state.
 * - `starting`: checking hardware, awaiting permission, or starting sensors.
 * - `listening`: sensors started; a reading should follow shortly.
 * - `permission-denied`: the user or OS refused native compass access.
 * - `unavailable`: the device confirmed it has no compass hardware.
 * - `error`: startup failed for another reason.
 *
 * On web this is `listening` once event handlers are attached; the browser
 * permission prompt is requested separately from a user gesture.
 */
export type DeviceHeadingStatus =
  | 'starting'
  | 'listening'
  | 'permission-denied'
  | 'unavailable'
  | 'error';

/** Live compass reading consumed by the map heading triangle. */
export interface DeviceHeading {
  // Smoothed heading in degrees, or null before a valid sensor reading.
  headingDeg: number | null;
  // Identifies compass data; null lets the map select its GPS fallback.
  source: 'compass' | null;
  // North reference used to decide whether magnetic declination is needed.
  reference: CompassReference | null;
  // Startup progress, so consumers can tell a pending prompt from no signal.
  status: DeviceHeadingStatus;
  // iOS Safari permission request; call from a user gesture.
  requestWebPermission: () => void;
}

/** Heading fields sent to consumers when a compass sample changes. */
export type DeviceHeadingUpdate = Omit<
  DeviceHeading,
  'requestWebPermission' | 'status'
>;

/** Native compass access was refused, as opposed to failing to start. */
class CompassPermissionDeniedError extends Error {}

/**
 * Capgo iOS uses CLHeading.trueHeading. Android and the web APIs are
 * magnetic — MapComponent applies WMM declination for those.
 */
const NATIVE_REFERENCE: Record<'ios' | 'android', CompassReference> = {
  ios: 'true',
  android: 'magnetic',
};

type NativeHeadingListener = (heading: number) => void;

/** Handle returned after Capgo's heading listener is registered. */
interface NativeCompassSession {
  // Remove the event listener before stopping the sensor stream.
  remove: () => Promise<void>;
}

/**
 * Capgo start/stop is process-global. Ref-count so two maps can share one
 * sensor session, and so unmount during `startListening()` still stops it.
 */
const nativeHeadingListeners = new Set<NativeHeadingListener>();
// Share startup between mounted maps instead of starting Capgo twice.
let nativeStartPromise: Promise<NativeCompassSession | null> | null = null;
// Wait for the previous global sensor session to stop before starting another.
let nativeStopPromise: Promise<void> | null = null;
/**
 * Latest heading from the running session. iOS sends one heading at startup and
 * then only after the device turns past Core Location's 1° filter, so a consumer
 * joining while the device is still needs this value to get a reading at all.
 */
let lastNativeHeading: number | null = null;

/** Check access, start Capgo's shared sensor listener, and return its handle. */
async function startNativeCompassSession(): Promise<NativeCompassSession | null> {
  const platform = Capacitor.getPlatform();

  if (platform === 'android') {
    // Capgo can produce plausible readings without a magnetometer, so check
    // the actual hardware before treating its output as a compass heading.
    try {
      const availability = await getCachedAndroidCompassSensorAvailability();
      const missingSensors: string[] = [];
      if (!availability.accelerometerAvailable) {
        missingSensors.push('accelerometer');
      }
      if (!availability.magneticFieldAvailable) {
        missingSensors.push('magnetometer');
      }
      if (missingSensors.length > 0) {
        logWarn(
          `Android compass unavailable; missing ${missingSensors.join(' and ')}. Using GPS course-over-ground.`
        );
        return null;
      }
    } catch (error) {
      // A failed bridge check does not confirm missing hardware; retain the
      // existing Capgo startup path and report the check failure separately.
      logWarn(
        'Failed to check Android compass sensor availability; continuing with Capgo Compass:',
        error
      );
    }
  }

  if (platform === 'ios') {
    try {
      const availability = await getCachedIOSCompassAvailability();
      if (!availability.headingAvailable) {
        logWarn(
          'iOS compass unavailable; device heading is not supported. Using GPS course-over-ground.'
        );
        return null;
      }
    } catch (error) {
      // A failed check does not confirm missing heading hardware.
      logWarn(
        'Failed to check iOS compass availability; continuing with Capgo Compass:',
        error
      );
    }
  }

  // Request access only when the platform reports a prompt state.
  const current = await CapgoCompass.checkPermissions();
  if (
    current.compass === 'prompt' ||
    current.compass === 'prompt-with-rationale'
  ) {
    const requested = await CapgoCompass.requestPermissions();
    if (requested.compass !== 'granted') {
      throw new CompassPermissionDeniedError(
        'Compass permission was not granted'
      );
    }
  } else if (current.compass === 'denied') {
    throw new CompassPermissionDeniedError('Compass permission denied');
  }

  // Disable this session's callback even if native listener removal fails.
  let active = true;
  // Forward only usable bearings to the maps sharing this native session.
  const handle = await CapgoCompass.addListener('headingChange', event => {
    if (!active || nativeStopPromise || !isFiniteHeading(event.value)) {
      return;
    }
    lastNativeHeading = event.value;
    for (const listener of nativeHeadingListeners) {
      listener(event.value);
    }
  });
  try {
    // Remove the event listener if the sensor session fails to start.
    await CapgoCompass.startListening(NATIVE_COMPASS_OPTIONS);
  } catch (error) {
    active = false;
    await handle.remove();
    throw error;
  }
  return {
    remove: async () => {
      active = false;
      await handle.remove();
    },
  };
}

/** A consumer's membership of the shared native sensor session. */
interface NativeHeadingSubscription {
  // False when the device has no compass hardware, so nothing was started.
  started: boolean;
  release: () => Promise<void>;
}

/** Add a map to the shared sensor session and return a handle to release it. */
async function subscribeNativeHeading(
  listener: NativeHeadingListener
): Promise<NativeHeadingSubscription> {
  nativeHeadingListeners.add(listener);
  if (!nativeStartPromise) {
    nativeStartPromise = nativeStopPromise
      ? nativeStopPromise.then(startNativeCompassSession)
      : startNativeCompassSession();
  }

  /** Remove this map and stop the sensors when it was the last subscriber. */
  const release = async () => {
    if (!nativeHeadingListeners.has(listener)) {
      return;
    }
    nativeHeadingListeners.delete(listener);
    // Keep the shared sensor active until the last map releases its listener.
    if (nativeHeadingListeners.size > 0) {
      return;
    }
    const pending = nativeStartPromise;
    nativeStartPromise = null;
    lastNativeHeading = null;
    if (!pending) {
      return;
    }

    // Publish the shutdown promise before yielding so new subscribers wait
    // until the previous native session has finished stopping.
    const stopping = (async () => {
      let handle: NativeCompassSession | null;
      try {
        handle = await pending;
      } catch {
        // Session never started; nothing to stop.
        return;
      }

      if (!handle) {
        return;
      }

      try {
        await handle.remove();
      } finally {
        // Still attempt to stop the sensors if listener removal fails.
        await CapgoCompass.stopListening();
      }
    })();

    // A failed shutdown should not permanently prevent future startup.
    const settled = stopping.catch(error => {
      logWarn('Failed to stop native compass:', error);
    });
    nativeStopPromise = settled;
    await settled;
    if (nativeStopPromise === settled) {
      nativeStopPromise = null;
    }
  };

  try {
    const session = await nativeStartPromise;
    // Android streams continuously and discards each consumer's first sample,
    // so silence there means a stale sensor rather than a still device.
    if (
      Capacitor.getPlatform() === 'ios' &&
      lastNativeHeading !== null &&
      nativeHeadingListeners.has(listener)
    ) {
      listener(lastNativeHeading);
    }
    return {started: session !== null, release};
  } catch (error) {
    await release();
    throw error;
  }
}

/**
 * Read and smooth compass updates while mounted.
 * @param onHeadingChange Optional callback for redraws without React rerenders.
 */
export function useDeviceHeading(
  onHeadingChange?: (heading: DeviceHeadingUpdate) => void
): DeviceHeading {
  // Use React state only for consumers without an update callback.
  const [headingDeg, setHeadingDeg] = useState<number | null>(null);
  const [status, setStatus] = useState<DeviceHeadingStatus>('starting');
  const platform = Capacitor.getPlatform();

  // Retain smoothing history and the last published value between samples.
  const smoothingStateRef = useRef<HeadingSmoothingState>(
    createHeadingSmoothingState()
  );
  const lastPublishedHeadingRef = useRef<number | null>(null);
  const lastHeadingPublishTimeRef = useRef(0);

  // Read the latest callback without restarting the sensor subscription.
  const onHeadingChangeRef = useRef(onHeadingChange);
  onHeadingChangeRef.current = onHeadingChange;

  // Capgo Android may emit one reading before both sensor vectors are ready.
  // Only Android discards its first sample, including after a stale period.
  const ignoreInitialAndroidSampleRef = useRef(platform === 'android');
  // Track silence on Android; iOS may legitimately pause heading events at rest.
  const staleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Browser orientation permission must be requested from a user gesture.
  const webPermissionRequestedRef = useRef(false);

  // iOS uses true north; Android and web report magnetic north.
  const reference: CompassReference | null =
    platform === 'ios' || platform === 'android'
      ? NATIVE_REFERENCE[platform]
      : platform === 'web'
        ? 'magnetic'
        : null;

  /** Send heading updates through the callback or the hook's React state. */
  const publishHeading = useCallback(
    (nextHeading: number | null, now = performance.now()) => {
      lastPublishedHeadingRef.current = nextHeading;
      lastHeadingPublishTimeRef.current = nextHeading == null ? 0 : now;
      const update: DeviceHeadingUpdate = {
        headingDeg: nextHeading,
        source: nextHeading == null ? null : 'compass',
        reference: nextHeading == null ? null : reference,
      };
      // Maps can redraw from the callback without rerendering the hook's owner.
      if (onHeadingChangeRef.current) {
        onHeadingChangeRef.current(update);
      } else {
        setHeadingDeg(nextHeading);
      }
    },
    [reference]
  );

  /** Clear Android's heading after updates stop so the map can use GPS.
   * iOS may stop sending updates when the device is stationary,
   * so missing events do not necessarily mean the heading is stale.
   */
  const armAndroidStaleTimer = useCallback(() => {
    if (platform !== 'android') {
      return;
    }

    if (staleTimerRef.current !== null) {
      clearTimeout(staleTimerRef.current);
    }

    staleTimerRef.current = setTimeout(() => {
      staleTimerRef.current = null;
      // Discard old smoothing history and warm up when Android events resume.
      smoothingStateRef.current = createHeadingSmoothingState();
      ignoreInitialAndroidSampleRef.current = true;
      publishHeading(null);
    }, ANDROID_HEADING_STALE_AFTER_MS);
  }, [platform, publishHeading]);

  /** Validate, warm up, smooth, and publish one compass sample. */
  const receiveHeading = useCallback(
    (heading: number) => {
      if (!isFiniteHeading(heading)) {
        return;
      }
      armAndroidStaleTimer();
      if (platform === 'android' && ignoreInitialAndroidSampleRef.current) {
        // Capgo may calculate its first event before both sensor vectors
        // have been populated. Discard one Android sample during warm-up.
        ignoreInitialAndroidSampleRef.current = false;
        return;
      }

      const before = smoothingStateRef.current;
      // Use elapsed monotonic time so uneven sensor intervals smooth consistently.
      const now = performance.now();
      const after = smoothHeadingSample(before, heading, now);
      smoothingStateRef.current = after;
      const nextHeading = after.headingDeg;
      if (nextHeading == null) {
        return;
      }

      // Always publish the first valid heading immediately.
      const lastPublished = lastPublishedHeadingRef.current;
      if (lastPublished == null) {
        publishHeading(nextHeading, now);
        return;
      }

      const hasEnoughTimeElapsed =
        now - lastHeadingPublishTimeRef.current >=
        HEADING_MIN_PUBLISH_INTERVAL_MS;

      // Compare with the last published heading so small changes accumulate.
      const hasHeadingChanged =
        Math.abs(signedHeadingDelta(lastPublished, nextHeading)) >=
        HEADING_UPDATE_THRESHOLD_DEG;

      if (hasEnoughTimeElapsed && hasHeadingChanged) {
        publishHeading(nextHeading, now);
      }
    },
    [armAndroidStaleTimer, platform, publishHeading]
  );

  /** Listen to browser orientation events and return a cleanup function. */
  const startWebCompass = useCallback(
    () => subscribeWebOrientationHeading(receiveHeading),
    [receiveHeading]
  );

  /** Request browser compass access once, from a user gesture on iOS Safari. */
  const requestWebPermission = useCallback(() => {
    if (
      Capacitor.getPlatform() !== 'web' ||
      webPermissionRequestedRef.current
    ) {
      return;
    }
    webPermissionRequestedRef.current = true;

    void requestWebOrientationPermission().then(result => {
      if (result === 'error') {
        webPermissionRequestedRef.current = false;
      } else if (result === 'denied') {
        logWarn('Device orientation permission was not granted');
      }
    });
  }, []);

  /** Start the platform compass listener and stop it when this hook unmounts. */
  useEffect(() => {
    let cancelled = false;
    let removeWeb: (() => void) | undefined;
    let releaseNative: (() => Promise<void>) | undefined;

    /** Join the shared native session and release it if this hook unmounts. */
    const startNative = async () => {
      try {
        const subscribe = subscribeNativeHeading(heading => {
          if (!cancelled) {
            receiveHeading(heading);
          }
        });
        // Assigned before awaiting start so unmount during startListening
        // still releases (and stops sensors if this was the last map).
        /** Release this map's subscription after startup completes. */
        releaseNative = async () => {
          let subscription: NativeHeadingSubscription;
          try {
            subscription = await subscribe;
          } catch {
            // Start failed; subscribeNativeHeading already released.
            return;
          }
          await subscription.release();
        };
        const {started} = await subscribe;
        if (cancelled) {
          await releaseNative();
          return;
        }
        setStatus(started ? 'listening' : 'unavailable');
      } catch (error) {
        if (!cancelled) {
          logWarn('Failed to start native compass:', error);
          setStatus(
            error instanceof CompassPermissionDeniedError
              ? 'permission-denied'
              : 'error'
          );
        }
      }
    };

    setStatus('starting');
    if (platform === 'ios' || platform === 'android') {
      void startNative();
    } else if (platform === 'web') {
      removeWeb = startWebCompass();
      setStatus('listening');
    } else {
      setStatus('unavailable');
    }

    /** Clear timers and release this map's sensor subscription on unmount. */
    return () => {
      cancelled = true;
      removeWeb?.();
      if (platform === 'android') {
        ignoreInitialAndroidSampleRef.current = true;
      }
      if (staleTimerRef.current !== null) {
        clearTimeout(staleTimerRef.current);
        staleTimerRef.current = null;
      }
      // Reset heading history before a subsequent subscription.
      smoothingStateRef.current = createHeadingSmoothingState();
      lastPublishedHeadingRef.current = null;
      lastHeadingPublishTimeRef.current = 0;
      void releaseNative?.().catch(error => {
        logWarn('Failed to stop native compass:', error);
      });
    };
  }, [platform, receiveHeading, startWebCompass]);

  return {
    headingDeg,
    source: headingDeg == null ? null : 'compass',
    reference: headingDeg == null ? null : reference,
    status,
    requestWebPermission,
  };
}
