// SPDX-License-Identifier: Apache-2.0

import {Geolocation} from '@capacitor/geolocation';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {ComponentProps} from 'react';
import {describe, expect, it, vi} from 'vitest';
import {TakePoint} from './index';

vi.mock('@capacitor/geolocation', () => ({
  Geolocation: {getCurrentPosition: vi.fn()},
}));

const COORDS = {
  latitude: -33.87,
  longitude: 151.21,
  accuracy: 5,
  altitude: 12,
  altitudeAccuracy: 3,
  speed: 2,
  heading: 300,
  magneticHeading: 299,
  trueHeading: 300,
  headingAccuracy: 10,
  course: 45,
};

/** Press the capture button and return the stored point's properties. */
async function capture(coords: typeof COORDS) {
  vi.mocked(Geolocation.getCurrentPosition).mockResolvedValue({
    timestamp: 1,
    coords,
  });
  const setFieldData = vi.fn();
  render(
    <TakePoint
      {...({
        label: 'Point',
        config: {mode: 'full', appName: 'Test'},
        state: {value: undefined, meta: {errors: []}},
        setFieldData,
      } as unknown as ComponentProps<typeof TakePoint>)}
    />
  );
  await userEvent.click(screen.getByRole('button', {name: 'Point'}));
  await waitFor(() => expect(setFieldData).toHaveBeenCalled());
  return setFieldData.mock.calls[0][0].properties;
}

describe('TakePoint heading', () => {
  it('stores the direction of travel, not the compass bearing', async () => {
    const properties = await capture(COORDS);
    expect(properties.heading).toBe(45);
    expect(Object.keys(properties).sort()).toEqual([
      'accuracy',
      'altitude',
      'altitude_accuracy',
      'heading',
      'speed',
      'timestamp',
    ]);
  });

  it('stores null when the course is unknown', async () => {
    // Android omits the key instead of sending null.
    const {course: _course, ...stationary} = COORDS;
    const properties = await capture(stationary as typeof COORDS);
    expect(properties.heading).toBeNull();
  });
});
