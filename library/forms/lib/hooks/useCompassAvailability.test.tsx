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
  useCompassAvailability,
  WEB_COMPASS_PROBE_TIMEOUT_MS,
} from './useCompassAvailability';

describe('useCompassAvailability', () => {
  const originalDeviceOrientationEvent = window.DeviceOrientationEvent;

  beforeEach(() => {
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
  });
});
