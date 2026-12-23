// SPDX-License-Identifier: Apache-2.0

/*
 * Description:
 *   useDeviceHeading: web DeviceOrientation path and native Capgo startup.
 *   Mocks are vi.hoisted so the vi.mock factories can close over them.
 */

import {act, cleanup, renderHook, waitFor} from '@testing-library/react';
import * as React from 'react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  getPlatform: vi.fn(() => 'web'),
  addListener: vi.fn(),
  startListening: vi.fn(),
  stopListening: vi.fn(),
  checkPermissions: vi.fn(),
  requestPermissions: vi.fn(),
  getAndroidCompassSensorAvailability: vi.fn(),
  getIOSCompassAvailability: vi.fn(),
  logWarn: vi.fn(),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {getPlatform: () => mocks.getPlatform()},
}));

vi.mock('@capgo/capacitor-compass', () => ({
  CapgoCompass: {
    addListener: mocks.addListener,
    startListening: mocks.startListening,
    stopListening: mocks.stopListening,
    checkPermissions: mocks.checkPermissions,
    requestPermissions: mocks.requestPermissions,
  },
}));

vi.mock('../logging', () => ({
  logWarn: (...args: unknown[]) => mocks.logWarn(...args),
}));

vi.mock('../native/androidCompassSensors', () => ({
  getAndroidCompassSensorAvailability:
    mocks.getAndroidCompassSensorAvailability,
}));

vi.mock('../native/iosCompassAvailability', () => ({
  getIOSCompassAvailability: mocks.getIOSCompassAvailability,
}));

// Reload the hook module between tests to isolate its shared native session.
type UseDeviceHeadingModule = typeof import('./useDeviceHeading');
let useDeviceHeading: UseDeviceHeadingModule['useDeviceHeading'];
let ANDROID_HEADING_STALE_AFTER_MS: number;

type HeadingChange = (event: {value: number}) => void;

/** Let queued permission and sensor-start promises settle inside React's act. */
async function flushNativeStart() {
  await act(async () => {
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve();
    }
  });
}

/** Set up a granted native compass session and expose its test listener. */
function mockGrantedNativeListener() {
  const listener: {current?: HeadingChange} = {};
  const remove = vi.fn().mockResolvedValue(undefined);
  mocks.checkPermissions.mockResolvedValue({compass: 'granted'});
  mocks.addListener.mockImplementation(
    async (_event: string, cb: HeadingChange) => {
      listener.current = cb;
      return {remove};
    }
  );
  mocks.startListening.mockResolvedValue(undefined);
  mocks.stopListening.mockResolvedValue(undefined);
  return {listener, remove};
}

describe('useDeviceHeading', () => {
  const originalDeviceOrientationEvent = window.DeviceOrientationEvent;

  beforeEach(async () => {
    // Keep the same React instance as Testing Library after resetting modules.
    vi.resetModules();
    vi.doMock('react', () => React);
    const headingModule = await import('./useDeviceHeading');
    useDeviceHeading = headingModule.useDeviceHeading;
    ANDROID_HEADING_STALE_AFTER_MS =
      headingModule.ANDROID_HEADING_STALE_AFTER_MS;

    mocks.getPlatform.mockReturnValue('web');
    mocks.addListener.mockReset();
    mocks.startListening.mockReset();
    mocks.stopListening.mockReset();
    mocks.checkPermissions.mockReset();
    mocks.requestPermissions.mockReset();
    mocks.getAndroidCompassSensorAvailability.mockReset();
    mocks.getAndroidCompassSensorAvailability.mockResolvedValue({
      accelerometerAvailable: true,
      magneticFieldAvailable: true,
    });
    mocks.getIOSCompassAvailability.mockReset();
    mocks.getIOSCompassAvailability.mockResolvedValue({headingAvailable: true});
    mocks.logWarn.mockReset();
  });

  afterEach(async () => {
    cleanup();
    await flushNativeStart();
    window.DeviceOrientationEvent = originalDeviceOrientationEvent;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('reads webkitCompassHeading from deviceorientation', () => {
    const {result} = renderHook(() => useDeviceHeading());

    act(() => {
      window.dispatchEvent(
        Object.assign(new Event('deviceorientation'), {
          webkitCompassHeading: 123,
          alpha: 10,
          absolute: true,
        })
      );
    });

    expect(result.current.headingDeg).toBe(123);
    expect(result.current.source).toBe('compass');
    expect(result.current.reference).toBe('magnetic');
    expect(mocks.startListening).not.toHaveBeenCalled();
  });

  it('reads absolute orientation and removes both web listeners on unmount', () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    const onHeadingChange = vi.fn();
    const {unmount} = renderHook(() => useDeviceHeading(onHeadingChange));

    act(() => {
      window.dispatchEvent(
        Object.assign(new Event('deviceorientationabsolute'), {
          alpha: 270,
          absolute: true,
        })
      );
    });
    expect(onHeadingChange).toHaveBeenCalledExactlyOnceWith({
      headingDeg: 90,
      source: 'compass',
      reference: 'magnetic',
    });

    unmount();
    for (const event of ['deviceorientationabsolute', 'deviceorientation']) {
      const registration = add.mock.calls.find(([name]) => name === event);
      expect(registration).toBeDefined();
      expect(remove).toHaveBeenCalledWith(event, registration?.[1], true);
    }
  });

  it('starts Capgo on native platforms', async () => {
    mocks.getPlatform.mockReturnValue('android');
    mockGrantedNativeListener();

    renderHook(() => useDeviceHeading());
    await flushNativeStart();

    expect(mocks.checkPermissions).toHaveBeenCalled();
    expect(mocks.addListener).toHaveBeenCalledWith(
      'headingChange',
      expect.any(Function)
    );
    expect(mocks.startListening).toHaveBeenCalled();
  });

  it('turns down the native throttle so a still phone keeps reporting', async () => {
    mocks.getPlatform.mockReturnValue('android');
    mockGrantedNativeListener();

    renderHook(() => useDeviceHeading());
    await flushNativeStart();

    // Zero or omitted means Capgo's defaults: 2 degrees and 100 ms.
    const options = mocks.startListening.mock.calls[0][0];
    expect(options.minHeadingChange).toBeGreaterThan(0);
    expect(options.minHeadingChange).toBeLessThan(0.1);
    expect(options.minInterval).toBeGreaterThan(0);
    expect(options.minInterval).toBeLessThan(33);
  });

  it('starts Capgo when Android reports both required sensors', async () => {
    mocks.getPlatform.mockReturnValue('android');
    mockGrantedNativeListener();

    renderHook(() => useDeviceHeading());
    await flushNativeStart();

    expect(mocks.getAndroidCompassSensorAvailability).toHaveBeenCalledTimes(1);
    expect(mocks.startListening).toHaveBeenCalledTimes(1);
  });

  it('skips Capgo when Android confirms a required sensor is missing', async () => {
    mocks.getPlatform.mockReturnValue('android');
    mocks.getAndroidCompassSensorAvailability.mockResolvedValue({
      accelerometerAvailable: true,
      magneticFieldAvailable: false,
    });

    const {result} = renderHook(() => useDeviceHeading());
    await flushNativeStart();

    expect(mocks.checkPermissions).not.toHaveBeenCalled();
    expect(mocks.addListener).not.toHaveBeenCalled();
    expect(mocks.startListening).not.toHaveBeenCalled();
    expect(result.current.headingDeg).toBeNull();
    expect(result.current.source).toBeNull();
    expect(mocks.logWarn).toHaveBeenCalledWith(
      'Android compass unavailable; missing magnetometer. Using GPS course-over-ground.'
    );
  });

  it('skips Capgo when Android has no accelerometer', async () => {
    mocks.getPlatform.mockReturnValue('android');
    mocks.getAndroidCompassSensorAvailability.mockResolvedValue({
      accelerometerAvailable: false,
      magneticFieldAvailable: true,
    });

    const {result} = renderHook(() => useDeviceHeading());
    await flushNativeStart();

    expect(mocks.getAndroidCompassSensorAvailability).toHaveBeenCalledTimes(1);
    expect(mocks.checkPermissions).not.toHaveBeenCalled();
    expect(mocks.addListener).not.toHaveBeenCalled();
    expect(mocks.startListening).not.toHaveBeenCalled();
    expect(result.current.headingDeg).toBeNull();
    expect(result.current.source).toBeNull();
  });

  it('logs a failed Android capability check and continues with Capgo', async () => {
    mocks.getPlatform.mockReturnValue('android');
    mockGrantedNativeListener();
    const checkError = new Error('native bridge unavailable');
    mocks.getAndroidCompassSensorAvailability.mockRejectedValueOnce(checkError);

    const first = renderHook(() => useDeviceHeading());
    await flushNativeStart();

    expect(mocks.startListening).toHaveBeenCalledTimes(1);
    expect(mocks.logWarn).toHaveBeenCalledWith(
      'Failed to check Android compass sensor availability; continuing with Capgo Compass:',
      checkError
    );

    first.unmount();
    await flushNativeStart();

    // A later session retries the capability check instead of reusing the rejection.
    mocks.getAndroidCompassSensorAvailability.mockResolvedValueOnce({
      accelerometerAvailable: true,
      magneticFieldAvailable: false,
    });
    renderHook(() => useDeviceHeading());
    await flushNativeStart();

    expect(mocks.getAndroidCompassSensorAvailability).toHaveBeenCalledTimes(2);
    expect(mocks.startListening).toHaveBeenCalledTimes(1);
  });

  it('checks iOS compass availability and starts Capgo when supported', async () => {
    mocks.getPlatform.mockReturnValue('ios');
    mockGrantedNativeListener();

    renderHook(() => useDeviceHeading());
    await flushNativeStart();

    expect(mocks.getAndroidCompassSensorAvailability).not.toHaveBeenCalled();
    expect(mocks.getIOSCompassAvailability).toHaveBeenCalledTimes(1);
    expect(mocks.startListening).toHaveBeenCalledTimes(1);
  });

  it('skips Capgo when iOS reports heading unavailable', async () => {
    mocks.getPlatform.mockReturnValue('ios');
    mocks.getIOSCompassAvailability.mockResolvedValue({
      headingAvailable: false,
    });

    const {result} = renderHook(() => useDeviceHeading());
    await flushNativeStart();

    expect(mocks.checkPermissions).not.toHaveBeenCalled();
    expect(mocks.addListener).not.toHaveBeenCalled();
    expect(mocks.startListening).not.toHaveBeenCalled();
    expect(result.current.headingDeg).toBeNull();
    expect(result.current.source).toBeNull();
    expect(mocks.logWarn).toHaveBeenCalledWith(
      'iOS compass unavailable; device heading is not supported. Using GPS course-over-ground.'
    );
  });

  it('continues with Capgo if the iOS availability check fails', async () => {
    mocks.getPlatform.mockReturnValue('ios');
    mockGrantedNativeListener();
    const checkError = new Error('native bridge unavailable');
    mocks.getIOSCompassAvailability.mockRejectedValue(checkError);

    renderHook(() => useDeviceHeading());
    await flushNativeStart();

    expect(mocks.startListening).toHaveBeenCalledTimes(1);
    expect(mocks.logWarn).toHaveBeenCalledWith(
      'Failed to check iOS compass availability; continuing with Capgo Compass:',
      checkError
    );
  });

  it('prompts for native permission when the plugin reports prompt', async () => {
    mocks.getPlatform.mockReturnValue('android');
    const {listener} = mockGrantedNativeListener();
    mocks.checkPermissions.mockResolvedValue({compass: 'prompt'});
    mocks.requestPermissions.mockResolvedValue({compass: 'granted'});

    const {result} = renderHook(() => useDeviceHeading());
    await flushNativeStart();

    expect(mocks.requestPermissions).toHaveBeenCalled();
    expect(mocks.startListening).toHaveBeenCalled();

    act(() => {
      listener.current?.({value: 40});
      listener.current?.({value: 42});
    });
    expect(result.current.headingDeg).toBe(42);
  });

  it('prompts with rationale the same way as prompt', async () => {
    mocks.getPlatform.mockReturnValue('ios');
    mockGrantedNativeListener();
    mocks.checkPermissions.mockResolvedValue({
      compass: 'prompt-with-rationale',
    });
    mocks.requestPermissions.mockResolvedValue({compass: 'granted'});

    renderHook(() => useDeviceHeading());
    await flushNativeStart();

    expect(mocks.requestPermissions).toHaveBeenCalled();
    expect(mocks.startListening).toHaveBeenCalled();
  });

  it('reports starting until a native permission prompt is answered', async () => {
    mocks.getPlatform.mockReturnValue('ios');
    mockGrantedNativeListener();
    mocks.checkPermissions.mockResolvedValue({compass: 'prompt'});
    let answer!: (result: {compass: string}) => void;
    mocks.requestPermissions.mockReturnValue(
      new Promise(resolve => {
        answer = resolve;
      })
    );

    const {result} = renderHook(() => useDeviceHeading());
    await flushNativeStart();
    expect(mocks.requestPermissions).toHaveBeenCalled();
    expect(result.current.status).toBe('starting');

    answer({compass: 'granted'});
    await flushNativeStart();
    expect(result.current.status).toBe('listening');
  });

  it('rechecks permission on a new session after a denial', async () => {
    mocks.getPlatform.mockReturnValue('ios');
    mockGrantedNativeListener();
    mocks.checkPermissions.mockResolvedValueOnce({compass: 'denied'});

    const first = renderHook(() => useDeviceHeading());
    await flushNativeStart();
    expect(first.result.current.status).toBe('permission-denied');
    first.unmount();
    await flushNativeStart();

    const second = renderHook(() => useDeviceHeading());
    await flushNativeStart();
    expect(second.result.current.status).toBe('listening');
  });

  it('distinguishes missing hardware and startup errors from denial', async () => {
    mocks.getPlatform.mockReturnValue('ios');
    mocks.getIOSCompassAvailability.mockResolvedValueOnce({
      headingAvailable: false,
    });
    const missing = renderHook(() => useDeviceHeading());
    await flushNativeStart();
    expect(missing.result.current.status).toBe('unavailable');
    missing.unmount();
    await flushNativeStart();

    mocks.getPlatform.mockReturnValue('android');
    mocks.checkPermissions.mockRejectedValue(new Error('bridge'));
    const failed = renderHook(() => useDeviceHeading());
    await flushNativeStart();
    expect(failed.result.current.status).toBe('error');
  });

  it('does not start listening when native permission is denied', async () => {
    mocks.getPlatform.mockReturnValue('ios');
    mocks.checkPermissions.mockResolvedValue({compass: 'denied'});

    const {result} = renderHook(() => useDeviceHeading());
    await flushNativeStart();

    expect(mocks.requestPermissions).not.toHaveBeenCalled();
    expect(mocks.addListener).not.toHaveBeenCalled();
    expect(mocks.startListening).not.toHaveBeenCalled();
    expect(result.current.headingDeg).toBeNull();
  });

  it('does not start listening when a permission prompt is refused', async () => {
    mocks.getPlatform.mockReturnValue('android');
    mocks.checkPermissions.mockResolvedValue({compass: 'prompt'});
    mocks.requestPermissions.mockResolvedValue({compass: 'denied'});

    renderHook(() => useDeviceHeading());
    await flushNativeStart();

    expect(mocks.addListener).not.toHaveBeenCalled();
    expect(mocks.startListening).not.toHaveBeenCalled();
  });

  it('logs and continues when native permission check throws', async () => {
    mocks.getPlatform.mockReturnValue('android');
    mocks.checkPermissions.mockRejectedValue(new Error('no sensor'));

    renderHook(() => useDeviceHeading());
    await flushNativeStart();

    expect(mocks.logWarn).toHaveBeenCalledWith(
      'Failed to start native compass:',
      expect.any(Error)
    );
    expect(mocks.startListening).not.toHaveBeenCalled();
  });

  it('removes the native listener if sensor startup rejects', async () => {
    mocks.getPlatform.mockReturnValue('ios');
    const {listener, remove} = mockGrantedNativeListener();
    const error = new Error('sensor startup failed');
    mocks.startListening.mockRejectedValueOnce(error);
    const onHeadingChange = vi.fn();

    renderHook(() => useDeviceHeading(onHeadingChange));
    await flushNativeStart();

    expect(mocks.startListening).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(mocks.logWarn).toHaveBeenCalledWith(
      'Failed to start native compass:',
      error
    );
    act(() => listener.current?.({value: 90}));
    expect(onHeadingChange).not.toHaveBeenCalled();
  });

  it('logs when native stop throws on unmount', async () => {
    mocks.getPlatform.mockReturnValue('android');
    mockGrantedNativeListener();
    mocks.stopListening.mockRejectedValue(new Error('already stopped'));

    const {unmount} = renderHook(() => useDeviceHeading());
    await flushNativeStart();

    unmount();

    await waitFor(() => {
      expect(mocks.logWarn).toHaveBeenCalledWith(
        'Failed to stop native compass:',
        expect.any(Error)
      );
    });
  });

  it('applies a native headingChange on Android as magnetic', async () => {
    mocks.getPlatform.mockReturnValue('android');
    const {listener} = mockGrantedNativeListener();

    const {result} = renderHook(() => useDeviceHeading());
    await flushNativeStart();

    act(() => {
      listener.current?.({value: 70});
      listener.current?.({value: 77});
    });

    expect(result.current.headingDeg).toBe(77);
    expect(result.current.source).toBe('compass');
    expect(result.current.reference).toBe('magnetic');
  });

  it('keeps a valid stationary Android heading when repeated at 270 degrees', async () => {
    mocks.getPlatform.mockReturnValue('android');
    const {listener} = mockGrantedNativeListener();

    const {result} = renderHook(() => useDeviceHeading());
    await flushNativeStart();

    act(() => {
      listener.current?.({value: 270}); // Android warm-up sample
      listener.current?.({value: 270});
      listener.current?.({value: 270});
    });

    expect(result.current.headingDeg).toBe(270);
    expect(result.current.source).toBe('compass');
    expect(result.current.reference).toBe('magnetic');
  });

  it('labels an iOS headingChange as true north', async () => {
    mocks.getPlatform.mockReturnValue('ios');
    const {listener} = mockGrantedNativeListener();

    const {result} = renderHook(() => useDeviceHeading());
    await flushNativeStart();

    act(() => {
      listener.current?.({value: 12});
    });

    expect(result.current.headingDeg).toBe(12);
    expect(result.current.source).toBe('compass');
    expect(result.current.reference).toBe('true');
  });

  it('ignores a non-finite native headingChange', async () => {
    mocks.getPlatform.mockReturnValue('android');
    const {listener} = mockGrantedNativeListener();

    const {result} = renderHook(() => useDeviceHeading());
    await flushNativeStart();

    act(() => {
      listener.current?.({value: Number.NaN});
    });

    expect(result.current.headingDeg).toBeNull();
    expect(result.current.reference).toBeNull();
  });

  it('ignores a native headingChange of -1', async () => {
    mocks.getPlatform.mockReturnValue('android');
    const {listener} = mockGrantedNativeListener();

    const {result} = renderHook(() => useDeviceHeading());
    await flushNativeStart();

    act(() => {
      listener.current?.({value: -1});
    });

    expect(result.current.headingDeg).toBeNull();
  });

  it('drops the first Android sensor event during warm-up', async () => {
    mocks.getPlatform.mockReturnValue('android');
    const {listener} = mockGrantedNativeListener();
    const {result} = renderHook(() => useDeviceHeading());
    await flushNativeStart();

    act(() => {
      listener.current?.({value: 270});
    });
    expect(result.current.headingDeg).toBeNull();

    act(() => {
      listener.current?.({value: 45});
    });
    expect(result.current.headingDeg).toBe(45);
  });

  it('expires stale Android compass data so map rendering can use GPS course', async () => {
    vi.useFakeTimers();
    mocks.getPlatform.mockReturnValue('android');
    const {listener} = mockGrantedNativeListener();
    const {result} = renderHook(() => useDeviceHeading());
    await flushNativeStart();

    act(() => {
      listener.current?.({value: 15}); // Android warm-up sample
      listener.current?.({value: 90});
    });
    expect(result.current.headingDeg).toBe(90);

    act(() => {
      vi.advanceTimersByTime(ANDROID_HEADING_STALE_AFTER_MS);
    });
    expect(result.current.headingDeg).toBeNull();
    expect(result.current.reference).toBeNull();

    act(() => {
      listener.current?.({value: 90}); // Warm-up after expiry
    });
    expect(result.current.headingDeg).toBeNull();
    act(() => {
      listener.current?.({value: 90});
    });
    expect(result.current.headingDeg).toBe(90);
  });

  it('stops the native session if the map unmounts while startListening is pending', async () => {
    mocks.getPlatform.mockReturnValue('android');
    let resolveStart: (() => void) | undefined;
    const startPending = new Promise<void>(resolve => {
      resolveStart = resolve;
    });
    mockGrantedNativeListener();
    mocks.startListening.mockReturnValue(startPending);

    const {unmount} = renderHook(() => useDeviceHeading());
    await flushNativeStart();
    expect(mocks.startListening).toHaveBeenCalledTimes(1);
    unmount();

    await act(async () => {
      resolveStart?.();
      for (let i = 0; i < 10; i += 1) {
        await Promise.resolve();
      }
    });

    await waitFor(() => {
      expect(mocks.stopListening).toHaveBeenCalledTimes(1);
    });
  });

  it('shares one native session across two maps', async () => {
    mocks.getPlatform.mockReturnValue('android');
    const {listener} = mockGrantedNativeListener();

    const first = renderHook(() => useDeviceHeading());
    const second = renderHook(() => useDeviceHeading());
    await flushNativeStart();

    expect(mocks.getAndroidCompassSensorAvailability).toHaveBeenCalledTimes(1);
    expect(mocks.startListening).toHaveBeenCalledTimes(1);

    act(() => {
      listener.current?.({value: 88});
      listener.current?.({value: 88});
    });
    expect(first.result.current.headingDeg).toBe(88);
    expect(second.result.current.headingDeg).toBe(88);

    first.unmount();
    await flushNativeStart();
    expect(mocks.stopListening).not.toHaveBeenCalled();

    second.unmount();
    await waitFor(() => {
      expect(mocks.stopListening).toHaveBeenCalledTimes(1);
    });
  });

  it('gives a consumer joining a running iOS session the latest heading', async () => {
    mocks.getPlatform.mockReturnValue('ios');
    const {listener} = mockGrantedNativeListener();

    const first = renderHook(() => useDeviceHeading());
    await flushNativeStart();
    act(() => listener.current?.({value: 88}));

    // The device is still, so iOS sends nothing more.
    const second = renderHook(() => useDeviceHeading());
    await flushNativeStart();
    expect(mocks.startListening).toHaveBeenCalledTimes(1);
    expect(second.result.current.headingDeg).toBe(88);
    expect(first.result.current.headingDeg).toBe(88);
  });

  it('does not reuse a heading from a previous iOS session', async () => {
    mocks.getPlatform.mockReturnValue('ios');
    const {listener} = mockGrantedNativeListener();

    const first = renderHook(() => useDeviceHeading());
    await flushNativeStart();
    act(() => listener.current?.({value: 88}));
    first.unmount();
    await flushNativeStart();

    const second = renderHook(() => useDeviceHeading());
    await flushNativeStart();
    expect(mocks.startListening).toHaveBeenCalledTimes(2);
    expect(second.result.current.headingDeg).toBeNull();
  });

  it('does not replay headings to consumers joining on Android', async () => {
    mocks.getPlatform.mockReturnValue('android');
    const {listener} = mockGrantedNativeListener();

    renderHook(() => useDeviceHeading());
    await flushNativeStart();
    act(() => listener.current?.({value: 88}));

    const second = renderHook(() => useDeviceHeading());
    await flushNativeStart();
    // Its first live sample is still the discarded warm-up sample.
    act(() => listener.current?.({value: 90}));
    expect(second.result.current.headingDeg).toBeNull();
  });

  it('waits for the previous native session to stop before starting another', async () => {
    mocks.getPlatform.mockReturnValue('ios');
    mockGrantedNativeListener();
    let resolveStop!: () => void;
    mocks.stopListening.mockReturnValueOnce(
      new Promise<void>(resolve => {
        resolveStop = resolve;
      })
    );

    const first = renderHook(() => useDeviceHeading());
    await flushNativeStart();
    first.unmount();
    await flushNativeStart();
    expect(mocks.stopListening).toHaveBeenCalledTimes(1);

    const second = renderHook(() => useDeviceHeading());
    await flushNativeStart();
    expect(mocks.startListening).toHaveBeenCalledTimes(1);

    resolveStop();
    await flushNativeStart();
    expect(mocks.startListening).toHaveBeenCalledTimes(2);
    second.unmount();
    await flushNativeStart();
    expect(mocks.stopListening).toHaveBeenCalledTimes(2);
  });

  it('ignores native sensor events after unmount during pending startup', async () => {
    mocks.getPlatform.mockReturnValue('android');
    const {listener} = mockGrantedNativeListener();
    let resolveStart!: () => void;
    mocks.startListening.mockReturnValueOnce(
      new Promise<void>(resolve => {
        resolveStart = resolve;
      })
    );
    const onHeadingChange = vi.fn();
    const {unmount} = renderHook(() => useDeviceHeading(onHeadingChange));
    await flushNativeStart();
    expect(mocks.startListening).toHaveBeenCalledTimes(1);
    unmount();
    act(() => {
      listener.current?.({value: 45});
      listener.current?.({value: 46});
    });
    expect(onHeadingChange).not.toHaveBeenCalled();
    resolveStart();
    await flushNativeStart();
    expect(mocks.stopListening).toHaveBeenCalledTimes(1);
  });

  it('publishes accumulated small heading changes', async () => {
    mocks.getPlatform.mockReturnValue('ios');
    const {listener} = mockGrantedNativeListener();
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const onHeadingChange = vi.fn();
    renderHook(() => useDeviceHeading(onHeadingChange));
    await flushNativeStart();

    act(() => listener.current?.({value: 90}));
    expect(onHeadingChange).toHaveBeenCalledTimes(1);
    now += 1000;
    act(() => listener.current?.({value: 90.06}));
    expect(onHeadingChange).toHaveBeenCalledTimes(1);
    now += 1000;
    act(() => listener.current?.({value: 90.12}));
    expect(onHeadingChange).toHaveBeenCalledTimes(2);
    expect(onHeadingChange.mock.calls[1][0].headingDeg).toBeGreaterThan(90.1);
  });

  it('enforces a 33 ms minimum interval between heading publishes', async () => {
    mocks.getPlatform.mockReturnValue('ios');
    const {listener} = mockGrantedNativeListener();
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const onHeadingChange = vi.fn();
    renderHook(() => useDeviceHeading(onHeadingChange));
    await flushNativeStart();

    act(() => listener.current?.({value: 90}));
    now += 32;
    act(() => listener.current?.({value: 110}));
    expect(onHeadingChange).toHaveBeenCalledTimes(1);

    now += 1;
    act(() => listener.current?.({value: 110}));
    expect(onHeadingChange).toHaveBeenCalledTimes(2);
  });

  it('stops native sensors even if removing the listener fails', async () => {
    mocks.getPlatform.mockReturnValue('ios');
    const {remove} = mockGrantedNativeListener();
    const error = new Error('remove failed');
    remove.mockRejectedValueOnce(error);
    const {unmount} = renderHook(() => useDeviceHeading());
    await flushNativeStart();
    unmount();
    await flushNativeStart();
    expect(mocks.stopListening).toHaveBeenCalledTimes(1);
    expect(mocks.logWarn).toHaveBeenCalledWith(
      'Failed to stop native compass:',
      error
    );
  });

  it('ignores web orientation without an absolute compass reading', () => {
    const {result} = renderHook(() => useDeviceHeading());

    act(() => {
      window.dispatchEvent(
        Object.assign(new Event('deviceorientation'), {
          alpha: 90,
        })
      );
    });

    expect(result.current.headingDeg).toBeNull();
  });

  it('requests web orientation permission once from a user gesture', async () => {
    const requestPermission = vi.fn().mockResolvedValue('granted');
    Object.defineProperty(window, 'DeviceOrientationEvent', {
      configurable: true,
      writable: true,
      value: {requestPermission},
    });

    const {result} = renderHook(() => useDeviceHeading());

    act(() => {
      result.current.requestWebPermission();
      result.current.requestWebPermission();
    });

    await waitFor(() => {
      expect(requestPermission).toHaveBeenCalledTimes(1);
    });
    expect(mocks.logWarn).not.toHaveBeenCalled();
  });

  it('warns when web orientation permission is refused', async () => {
    const requestPermission = vi.fn().mockResolvedValue('denied');
    Object.defineProperty(window, 'DeviceOrientationEvent', {
      configurable: true,
      writable: true,
      value: {requestPermission},
    });

    const {result} = renderHook(() => useDeviceHeading());

    act(() => {
      result.current.requestWebPermission();
    });

    await waitFor(() => {
      expect(mocks.logWarn).toHaveBeenCalledWith(
        'Device orientation permission was not granted'
      );
    });
  });

  it('warns when web orientation permission throws and allows retrying', async () => {
    const requestPermission = vi
      .fn()
      .mockRejectedValueOnce(new Error('must be a gesture'))
      .mockResolvedValueOnce('granted');
    Object.defineProperty(window, 'DeviceOrientationEvent', {
      configurable: true,
      writable: true,
      value: {requestPermission},
    });

    const {result} = renderHook(() => useDeviceHeading());

    act(() => {
      result.current.requestWebPermission();
    });

    await waitFor(() => {
      expect(mocks.logWarn).toHaveBeenCalledWith(
        'Failed to request device orientation permission:',
        expect.any(Error)
      );
    });

    act(() => {
      result.current.requestWebPermission();
    });

    await waitFor(() => {
      expect(requestPermission).toHaveBeenCalledTimes(2);
    });
  });

  it('does not request web permission on native platforms', () => {
    mocks.getPlatform.mockReturnValue('ios');
    mockGrantedNativeListener();
    const requestPermission = vi.fn();
    Object.defineProperty(window, 'DeviceOrientationEvent', {
      configurable: true,
      writable: true,
      value: {requestPermission},
    });

    const {result} = renderHook(() => useDeviceHeading());

    act(() => {
      result.current.requestWebPermission();
    });

    expect(requestPermission).not.toHaveBeenCalled();
  });
});
