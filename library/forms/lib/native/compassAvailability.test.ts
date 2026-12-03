// SPDX-License-Identifier: Apache-2.0

import {registerPlugin} from '@capacitor/core';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@capacitor/core', () => ({registerPlugin: vi.fn()}));

describe('native compass availability bridges', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.mocked(registerPlugin).mockReset();
  });

  it('lazily registers the Android bridge once and delegates each check', async () => {
    const availability = {
      accelerometerAvailable: true,
      magneticFieldAvailable: false,
    };
    const getAvailability = vi.fn().mockResolvedValue(availability);
    vi.mocked(registerPlugin).mockReturnValue({getAvailability});

    const {getAndroidCompassSensorAvailability} =
      await import('./androidCompassSensors');
    expect(registerPlugin).not.toHaveBeenCalled();

    await expect(getAndroidCompassSensorAvailability()).resolves.toBe(
      availability
    );
    expect(registerPlugin).toHaveBeenCalledExactlyOnceWith(
      'AndroidCompassSensors'
    );
    await expect(getAndroidCompassSensorAvailability()).resolves.toBe(
      availability
    );
    expect(registerPlugin).toHaveBeenCalledTimes(1);
    expect(getAvailability).toHaveBeenCalledTimes(2);
  });

  it('lazily registers the iOS bridge once and delegates each check', async () => {
    const availability = {headingAvailable: true};
    const getAvailability = vi.fn().mockResolvedValue(availability);
    vi.mocked(registerPlugin).mockReturnValue({getAvailability});

    const {getIOSCompassAvailability} =
      await import('./iosCompassAvailability');
    expect(registerPlugin).not.toHaveBeenCalled();

    await expect(getIOSCompassAvailability()).resolves.toBe(availability);
    expect(registerPlugin).toHaveBeenCalledExactlyOnceWith(
      'IOSCompassAvailability'
    );
    await expect(getIOSCompassAvailability()).resolves.toBe(availability);
    expect(registerPlugin).toHaveBeenCalledTimes(1);
    expect(getAvailability).toHaveBeenCalledTimes(2);
  });
});
