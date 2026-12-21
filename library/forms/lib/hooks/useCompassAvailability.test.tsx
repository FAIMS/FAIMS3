// SPDX-License-Identifier: Apache-2.0
import {act, renderHook, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  platform: 'web' as 'web' | 'android' | 'ios',
  getAndroidCompassSensorAvailability: vi.fn(),
  getIOSCompassAvailability: vi.fn(),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    getPlatform: () => mocks.platform,
  },
}));

vi.mock('../native/androidCompassSensors', () => ({
  getAndroidCompassSensorAvailability: () =>
    mocks.getAndroidCompassSensorAvailability(),
}));

vi.mock('../native/iosCompassAvailability', () => ({
  getIOSCompassAvailability: () => mocks.getIOSCompassAvailability(),
}));

import {
  COMPASS_AVAILABILITY_STORAGE_KEY,
  resetCompassAvailabilityStateForTests,
  setCompassCaptureFallback,
  useCompassAvailability,
  useCompassCaptureFallback,
  WEB_COMPASS_PROBE_TIMEOUT_MS,
  writeCachedCompassAvailability,
} from './useCompassAvailability';

describe('useCompassAvailability', () => {
  const originalDeviceOrientationEvent = window.DeviceOrientationEvent;

  beforeEach(() => {
    window.localStorage.clear();
    resetCompassAvailabilityStateForTests();
    mocks.platform = 'web';
    mocks.getAndroidCompassSensorAvailability.mockReset();
    mocks.getIOSCompassAvailability.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(window, 'DeviceOrientationEvent', {
      configurable: true,
      writable: true,
      value: originalDeviceOrientationEvent,
    });
  });

  it('reports available on Android when accelerometer and magnetometer are present', async () => {
    mocks.platform = 'android';
    mocks.getAndroidCompassSensorAvailability.mockResolvedValue({
      accelerometerAvailable: true,
      magneticFieldAvailable: true,
    });

    const {result} = renderHook(() => useCompassAvailability());
    await waitFor(() => expect(result.current).toBe('available'));
  });

  it('reports unavailable on Android when magnetometer is missing', async () => {
    mocks.platform = 'android';
    mocks.getAndroidCompassSensorAvailability.mockResolvedValue({
      accelerometerAvailable: true,
      magneticFieldAvailable: false,
    });

    const {result} = renderHook(() => useCompassAvailability());
    await waitFor(() => expect(result.current).toBe('unavailable'));
  });

  it('reports iOS heading availability from native plugin', async () => {
    mocks.platform = 'ios';
    mocks.getIOSCompassAvailability.mockResolvedValue({
      headingAvailable: false,
    });

    const {result} = renderHook(() => useCompassAvailability());
    await waitFor(() => expect(result.current).toBe('unavailable'));
  });

  it('reports unavailable on web after probe timeout when no compass events arrive', () => {
    vi.useFakeTimers();
    mocks.platform = 'web';
    Object.defineProperty(window, 'DeviceOrientationEvent', {
      configurable: true,
      writable: true,
      value: class FakeDeviceOrientationEvent extends Event {},
    });

    const {result} = renderHook(() => useCompassAvailability());
    expect(result.current).toBe('checking');

    act(() => {
      vi.advanceTimersByTime(WEB_COMPASS_PROBE_TIMEOUT_MS + 10);
    });
    expect(result.current).toBe('unavailable');
  });

  it('reports available on web immediately when an absolute orientation heading arrives', () => {
    vi.useFakeTimers();
    mocks.platform = 'web';
    Object.defineProperty(window, 'DeviceOrientationEvent', {
      configurable: true,
      writable: true,
      value: class FakeDeviceOrientationEvent extends Event {},
    });

    const {result} = renderHook(() => useCompassAvailability());

    act(() => {
      const event = new Event('deviceorientationabsolute') as Event & {
        alpha: number;
        absolute: boolean;
      };
      event.alpha = 90;
      event.absolute = true;
      window.dispatchEvent(event);
    });

    expect(result.current).toBe('available');
  });

  it('reports available on web when iOS Safari requestPermission API is present', async () => {
    mocks.platform = 'web';
    class FakeSafariOrientationEvent extends Event {
      static requestPermission = vi.fn(async () => 'granted' as const);
    }
    Object.defineProperty(window, 'DeviceOrientationEvent', {
      configurable: true,
      writable: true,
      value: FakeSafariOrientationEvent,
    });

    const {result} = renderHook(() => useCompassAvailability());
    await waitFor(() => expect(result.current).toBe('available'));
    expect(window.localStorage.getItem(COMPASS_AVAILABILITY_STORAGE_KEY)).toBe(
      'available'
    );
  });

  it('starts from cached unavailable on remount and re-verifies in the background', () => {
    vi.useFakeTimers();
    mocks.platform = 'web';
    window.localStorage.setItem(
      COMPASS_AVAILABILITY_STORAGE_KEY,
      'unavailable'
    );
    Object.defineProperty(window, 'DeviceOrientationEvent', {
      configurable: true,
      writable: true,
      value: class FakeDeviceOrientationEvent extends Event {},
    });

    const {result} = renderHook(() => useCompassAvailability());
    expect(result.current).toBe('unavailable');

    // Background probe proves compass is actually available
    act(() => {
      const event = new Event('deviceorientationabsolute') as Event & {
        alpha: number;
        absolute: boolean;
      };
      event.alpha = 45;
      event.absolute = true;
      window.dispatchEvent(event);
    });

    expect(result.current).toBe('available');
    expect(window.localStorage.getItem(COMPASS_AVAILABILITY_STORAGE_KEY)).toBe(
      'available'
    );
  });

  it('starts from cached available on remount and updates cache if background check fails', () => {
    vi.useFakeTimers();
    mocks.platform = 'web';
    window.localStorage.setItem(COMPASS_AVAILABILITY_STORAGE_KEY, 'available');
    Object.defineProperty(window, 'DeviceOrientationEvent', {
      configurable: true,
      writable: true,
      value: class FakeDeviceOrientationEvent extends Event {},
    });

    const {result} = renderHook(() => useCompassAvailability());
    expect(result.current).toBe('available');

    act(() => {
      vi.advanceTimersByTime(WEB_COMPASS_PROBE_TIMEOUT_MS + 10);
    });

    expect(result.current).toBe('unavailable');
    expect(window.localStorage.getItem(COMPASS_AVAILABILITY_STORAGE_KEY)).toBe(
      'unavailable'
    );
  });

  it('broadcasts writeCachedCompassAvailability updates immediately to all mounted hooks', async () => {
    mocks.platform = 'android';
    mocks.getAndroidCompassSensorAvailability.mockResolvedValue({
      accelerometerAvailable: true,
      magneticFieldAvailable: true,
    });

    const first = renderHook(() => useCompassAvailability());
    const second = renderHook(() => useCompassAvailability());

    await waitFor(() => {
      expect(first.result.current).toBe('available');
      expect(second.result.current).toBe('available');
    });
    // Probe ran only once across both mounted fields
    expect(mocks.getAndroidCompassSensorAvailability).toHaveBeenCalledTimes(1);

    // One field confirms the hardware is missing
    act(() => {
      writeCachedCompassAvailability('unavailable');
    });

    expect(first.result.current).toBe('unavailable');
    expect(second.result.current).toBe('unavailable');
  });

  it('restores a stale cached unavailable on Safari requestPermission browsers', () => {
    window.localStorage.setItem(
      COMPASS_AVAILABILITY_STORAGE_KEY,
      'unavailable'
    );
    class FakeSafariOrientationEvent extends Event {
      static requestPermission = vi.fn(async () => 'granted' as const);
    }
    Object.defineProperty(window, 'DeviceOrientationEvent', {
      configurable: true,
      writable: true,
      value: FakeSafariOrientationEvent,
    });

    const {result} = renderHook(() => useCompassAvailability());
    expect(result.current).toBe('available');
  });

  it.each(['android', 'ios'] as const)(
    'corrects a stale cached unavailable on %s',
    async platform => {
      mocks.platform = platform;
      window.localStorage.setItem(
        COMPASS_AVAILABILITY_STORAGE_KEY,
        'unavailable'
      );
      mocks.getAndroidCompassSensorAvailability.mockResolvedValue({
        accelerometerAvailable: true,
        magneticFieldAvailable: true,
      });
      mocks.getIOSCompassAvailability.mockResolvedValue({
        headingAvailable: true,
      });

      const {result} = renderHook(() => useCompassAvailability());
      expect(result.current).toBe('unavailable');
      await waitFor(() => expect(result.current).toBe('available'));
      expect(
        window.localStorage.getItem(COMPASS_AVAILABILITY_STORAGE_KEY)
      ).toBe('available');
    }
  );

  it('keeps cached unavailable when the native check fails', async () => {
    mocks.platform = 'ios';
    window.localStorage.setItem(
      COMPASS_AVAILABILITY_STORAGE_KEY,
      'unavailable'
    );
    mocks.getIOSCompassAvailability.mockRejectedValue(new Error('bridge'));

    const {result} = renderHook(() => useCompassAvailability());
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current).toBe('unavailable');
  });

  it('shares the capture fallback between hooks without persisting it', () => {
    const first = renderHook(() => useCompassCaptureFallback());
    const second = renderHook(() => useCompassCaptureFallback());

    act(() => setCompassCaptureFallback('permission-denied'));
    expect(first.result.current).toBe('permission-denied');
    expect(second.result.current).toBe('permission-denied');
    expect(window.localStorage.length).toBe(0);

    act(() => setCompassCaptureFallback(null));
    expect(second.result.current).toBeNull();
  });
});
