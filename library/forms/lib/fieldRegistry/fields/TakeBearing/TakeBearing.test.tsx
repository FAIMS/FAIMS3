// SPDX-License-Identifier: Apache-2.0
import type {BearingValue} from '@faims3/data-model';
import '@testing-library/jest-dom/vitest';
import {act, fireEvent, render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {useState} from 'react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import type {CompassAvailability} from '../../../hooks/useCompassAvailability';
import type {
  DeviceHeading,
  DeviceHeadingStatus,
} from '../../../hooks/useDeviceHeading';

const mockState = vi.hoisted(() => ({
  availability: 'available' as CompassAvailability,
  heading: {
    headingDeg: 142.46 as number | null,
    source: 'compass' as 'compass' | null,
    reference: 'magnetic' as 'true' | 'magnetic' | null,
    status: 'listening' as DeviceHeadingStatus,
    requestWebPermission: vi.fn(),
  } satisfies DeviceHeading,
  requestWebCompassPermission: vi.fn(
    async (): Promise<'granted' | 'denied' | 'not-required'> => 'not-required'
  ),
  writeCachedCompassAvailability: vi.fn(),
  useDeviceHeadingCalls: 0,
}));

// Keep the real session fallback store; stub hardware detection and prompts.
vi.mock('../../../hooks/useCompassAvailability', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../../hooks/useCompassAvailability')
  >()),
  useCompassAvailability: () => mockState.availability,
  requestWebCompassPermission: () => mockState.requestWebCompassPermission(),
  writeCachedCompassAvailability: (status: 'available' | 'unavailable') =>
    mockState.writeCachedCompassAvailability(status),
}));

vi.mock('../../../hooks/useDeviceHeading', () => ({
  useDeviceHeading: () => {
    mockState.useDeviceHeadingCalls += 1;
    return mockState.heading;
  },
}));

import {resetCompassAvailabilityStateForTests} from '../../../hooks/useCompassAvailability';
import {COMPASS_NO_SIGNAL_TIMEOUT_MS, takeBearingFieldSpec} from '.';
import {
  bearingToCardinal,
  bearingToCardinalLabel,
  formatBearing,
  formatBearingViewValue,
  parseManualBearing,
  roundBearing,
} from './bearingUtils';

type RenderParams = {
  precision?: number;
  buttonLabelText?: string;
  allowManualOverride?: boolean;
  initialValue?: BearingValue | null;
  disabled?: boolean;
};

function renderTakeBearingField({
  precision = 0,
  buttonLabelText,
  allowManualOverride = true,
  initialValue = null,
  disabled = false,
}: RenderParams = {}) {
  const setFieldDataCalls: Array<BearingValue | null> = [];
  const handleBlur = vi.fn();
  const user = userEvent.setup();

  const Wrapper = () => {
    const [value, setValue] = useState<BearingValue | null>(initialValue);

    return (
      <takeBearingFieldSpec.component
        name="bearing-field"
        fieldId="bearing-field"
        label="Compass Bearing"
        required={false}
        helperText=""
        advancedHelperText=""
        disabled={disabled}
        precision={precision}
        buttonLabelText={buttonLabelText}
        allowManualOverride={allowManualOverride}
        state={{value: {data: value}, meta: {errors: []}} as never}
        setFieldData={(next: unknown) => {
          const typed = next === null ? null : (next as BearingValue);
          setFieldDataCalls.push(typed);
          setValue(typed);
        }}
        setFieldAnnotation={vi.fn()}
        addAttachment={vi.fn(async () => 'attachment-id')}
        removeAttachment={vi.fn(async () => undefined)}
        handleBlur={handleBlur}
        trigger={{commit: vi.fn(async () => undefined)}}
        config={{} as never}
      />
    );
  };

  const rendered = render(<Wrapper />);
  return {...rendered, user, setFieldDataCalls, handleBlur};
}

describe('bearingUtils', () => {
  it('rounds bearings to the configured precision and wraps 360 to 0', () => {
    expect(roundBearing(142.46, 0)).toBe(142);
    expect(roundBearing(142.46, 1)).toBe(142.5);
    expect(roundBearing(142.464, 2)).toBe(142.46);
    expect(roundBearing(359.8, 0)).toBe(0);
    expect(roundBearing(359.99, 1)).toBe(0);
    expect(roundBearing(360, 0)).toBe(0);
  });

  it('maps bearings to 8-point cardinal directions', () => {
    expect(bearingToCardinal(0)).toBe('N');
    expect(bearingToCardinal(45)).toBe('NE');
    expect(bearingToCardinal(90)).toBe('E');
    expect(bearingToCardinal(135)).toBe('SE');
    expect(bearingToCardinal(180)).toBe('S');
    expect(bearingToCardinal(225)).toBe('SW');
    expect(bearingToCardinal(270)).toBe('W');
    expect(bearingToCardinal(315)).toBe('NW');
    expect(bearingToCardinal(359)).toBe('N');
  });

  it('formats bearings with fixed precision', () => {
    expect(formatBearing(90, 0)).toBe('90°');
    expect(formatBearing(90, 1)).toBe('90.0°');
    expect(formatBearing(90.25, 2)).toBe('90.25°');
  });

  it('validates manual bearing input in [0, 360] and normalizes 360 to 0', () => {
    expect(parseManualBearing('', 0).valid).toBe(false);
    expect(parseManualBearing('-1', 0).valid).toBe(false);
    expect(parseManualBearing('360.1', 1).valid).toBe(false);
    expect(parseManualBearing('abc', 0).valid).toBe(false);
    expect(parseManualBearing('142.46', 1)).toEqual({
      valid: true,
      value: 142.5,
    });
    expect(parseManualBearing('360', 0)).toEqual({valid: true, value: 0});
  });

  it('maps bearings to 8-point word-based direction labels', () => {
    expect(bearingToCardinalLabel(0)).toBe('North');
    expect(bearingToCardinalLabel(45)).toBe('North-East');
    expect(bearingToCardinalLabel(90)).toBe('East');
    expect(bearingToCardinalLabel(135)).toBe('South-East');
    expect(bearingToCardinalLabel(180)).toBe('South');
    expect(bearingToCardinalLabel(225)).toBe('South-West');
    expect(bearingToCardinalLabel(270)).toBe('West');
    expect(bearingToCardinalLabel(315)).toBe('North-West');
    expect(bearingToCardinalLabel(359)).toBe('North');
  });

  it('formats view values with word-based direction and returns null for empty values', () => {
    expect(formatBearingViewValue(null)).toBeNull();
    expect(formatBearingViewValue(undefined)).toBeNull();
    expect(formatBearingViewValue(135)).toBe('135° (South-East)');
    expect(formatBearingViewValue(135.5, 1)).toBe('135.5° (South-East)');
  });
});

describe('takeBearingFieldSpec', () => {
  it('registers as faims-custom::TakeBearing returning faims-core::JSON with a numeric valueMapper', () => {
    expect(takeBearingFieldSpec.namespace).toBe('faims-custom');
    expect(takeBearingFieldSpec.name).toBe('TakeBearing');
    expect(takeBearingFieldSpec.returns).toBe('faims-core::JSON');
    expect(takeBearingFieldSpec.valueMapper?.exprType).toBe('number');
    expect(
      takeBearingFieldSpec.valueMapper?.mapValue({
        value: 142.5,
        source: 'device-compass',
        type: 'magnetic',
      })
    ).toBe(142.5);
  });

  it('validates structured bearing JSON payloads with value in [0, 360]', () => {
    const schema = takeBearingFieldSpec.fieldDataSchemaFunction!({});
    expect(
      schema.safeParse({value: 0, source: 'device-compass', type: 'magnetic'})
        .success
    ).toBe(true);
    expect(
      schema.safeParse({value: 180.5, source: 'manual', type: 'magnetic'})
        .success
    ).toBe(true);
    expect(
      schema.safeParse({value: 360, source: 'manual', type: 'magnetic'}).success
    ).toBe(true);
    expect(
      schema.safeParse({value: -0.1, source: 'manual', type: 'magnetic'})
        .success
    ).toBe(false);
    expect(
      schema.safeParse({value: 360.1, source: 'manual', type: 'magnetic'})
        .success
    ).toBe(false);
    expect(
      schema.safeParse({value: 90, source: 'gps', type: 'magnetic'}).success
    ).toBe(false);
    expect(
      schema.safeParse({value: 90, source: 'device-compass', type: 'true'})
        .success
    ).toBe(true);
    expect(
      schema.safeParse({value: 90, source: 'manual', type: 'unknown'}).success
    ).toBe(true);
    expect(
      schema.safeParse({value: 90, source: 'manual', type: 'grid'}).success
    ).toBe(false);
    expect(schema.safeParse(90).success).toBe(false);
  });
});

describe('TakeBearing component', () => {
  beforeEach(() => {
    resetCompassAvailabilityStateForTests();
    mockState.availability = 'available';
    mockState.heading = {
      headingDeg: 142.46,
      source: 'compass',
      reference: 'magnetic',
      status: 'listening',
      requestWebPermission: vi.fn(),
    };
    mockState.requestWebCompassPermission.mockResolvedValue('not-required');
    mockState.writeCachedCompassAvailability.mockReset();
    mockState.useDeviceHeadingCalls = 0;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('Case A: hardware compass available', () => {
    it('does not listen to the compass until Take bearing is clicked', () => {
      renderTakeBearingField();
      expect(
        screen.getByRole('button', {name: /take bearing/i})
      ).toBeInTheDocument();
      expect(mockState.useDeviceHeadingCalls).toBe(0);
    });

    it('starts listening on Take bearing, shows live readout, and cancels cleanly', async () => {
      const {user, setFieldDataCalls} = renderTakeBearingField({precision: 1});

      await user.click(screen.getByRole('button', {name: /take bearing/i}));

      expect(mockState.useDeviceHeadingCalls).toBeGreaterThan(0);
      expect(screen.getByTestId('live-bearing-readout')).toHaveTextContent(
        '142.5° SE'
      );

      await user.click(screen.getByRole('button', {name: /cancel/i}));

      expect(setFieldDataCalls).toEqual([]);
      expect(
        screen.getByRole('button', {name: /take bearing/i})
      ).toBeInTheDocument();
    });

    it('confirms the live bearing as a BearingValue JSON object and shows the captured status display', async () => {
      const {user, setFieldDataCalls, handleBlur} = renderTakeBearingField({
        precision: 1,
      });

      await user.click(screen.getByRole('button', {name: /take bearing/i}));
      await user.click(screen.getByRole('button', {name: /confirm/i}));

      expect(setFieldDataCalls).toEqual([
        {value: 142.5, source: 'device-compass', type: 'magnetic'},
      ]);
      expect(handleBlur).toHaveBeenCalled();

      expect(screen.getByTestId('bearing-status-display')).toBeInTheDocument();
      expect(screen.getByTestId('captured-bearing-value')).toHaveTextContent(
        '142.5° South-East'
      );
      expect(
        screen.queryByTestId('bearing-direction-arrow')
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole('button', {name: /update bearing/i})
      ).toBeInTheDocument();
      expect(screen.getByRole('button', {name: /clear/i})).toBeInTheDocument();
    });

    it('records type: "true" when useDeviceHeading reports True North (e.g. native iOS)', async () => {
      mockState.heading = {
        ...mockState.heading,
        reference: 'true',
      };
      const {user, setFieldDataCalls} = renderTakeBearingField({precision: 1});

      await user.click(screen.getByRole('button', {name: /take bearing/i}));
      expect(screen.getByText('True North')).toBeInTheDocument();
      await user.click(screen.getByRole('button', {name: /confirm/i}));

      expect(setFieldDataCalls).toEqual([
        {value: 142.5, source: 'device-compass', type: 'true'},
      ]);
    });

    it('supports updating a captured bearing and cancelling back to the previous value', async () => {
      const {user, setFieldDataCalls} = renderTakeBearingField({
        precision: 0,
        initialValue: {value: 90, source: 'device-compass', type: 'magnetic'},
      });

      expect(screen.getByTestId('captured-bearing-value')).toHaveTextContent(
        '90° East'
      );

      // Start update then cancel -> keeps 90°
      await user.click(screen.getByRole('button', {name: /update bearing/i}));
      expect(screen.getByTestId('live-bearing-readout')).toHaveTextContent(
        '142° SE'
      );
      await user.click(screen.getByRole('button', {name: /cancel/i}));
      expect(screen.getByTestId('captured-bearing-value')).toHaveTextContent(
        '90° East'
      );
      expect(setFieldDataCalls).toEqual([]);

      // Start update then confirm -> updates to 142
      await user.click(screen.getByRole('button', {name: /update bearing/i}));
      await user.click(screen.getByRole('button', {name: /confirm/i}));
      expect(setFieldDataCalls).toEqual([
        {value: 142, source: 'device-compass', type: 'magnetic'},
      ]);
      expect(screen.getByTestId('captured-bearing-value')).toHaveTextContent(
        '142° South-East'
      );
    });

    it('allows switching to manual entry from live compass, returning to device compass, and resets to device compass on update', async () => {
      const {user, setFieldDataCalls} = renderTakeBearingField({precision: 0});

      await user.click(screen.getByRole('button', {name: /take bearing/i}));
      expect(screen.getByTestId('live-bearing-readout')).toBeInTheDocument();

      // Switch to manual override
      await user.click(screen.getByRole('button', {name: /enter manually/i}));
      expect(
        screen.queryByTestId('no-compass-warning')
      ).not.toBeInTheDocument();
      expect(
        screen.getByLabelText('Manual bearing in degrees')
      ).toBeInTheDocument();

      // Return to device compass via 'Use device compass'
      await user.click(
        screen.getByRole('button', {name: /use device compass/i})
      );
      expect(screen.getByTestId('live-bearing-readout')).toBeInTheDocument();

      // Switch to manual override again and submit a manual bearing
      await user.click(screen.getByRole('button', {name: /enter manually/i}));
      await user.type(
        screen.getByLabelText('Manual bearing in degrees'),
        '215'
      );
      await user.click(screen.getByRole('button', {name: /submit/i}));

      expect(setFieldDataCalls).toEqual([
        {value: 215, source: 'manual', type: 'unknown'},
      ]);
      expect(screen.getByTestId('captured-bearing-value')).toHaveTextContent(
        '215° South-West'
      );

      // Updating a captured bearing returns to live device compass
      await user.click(screen.getByRole('button', {name: /update bearing/i}));
      expect(screen.getByTestId('live-bearing-readout')).toBeInTheDocument();
    });

    it('clears a manual override back to the action button', async () => {
      const {user, setFieldDataCalls} = renderTakeBearingField();

      await user.click(screen.getByRole('button', {name: /take bearing/i}));
      await user.click(screen.getByRole('button', {name: /enter manually/i}));
      await user.type(
        screen.getByLabelText('Manual bearing in degrees'),
        '215'
      );
      await user.click(screen.getByRole('button', {name: /clear/i}));

      expect(setFieldDataCalls).toEqual([]);
      expect(
        screen.queryByLabelText('Manual bearing in degrees')
      ).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', {name: /take bearing/i}));
      expect(screen.getByTestId('live-bearing-readout')).toBeInTheDocument();
    });

    it('hides Enter manually when allowManualOverride is false', async () => {
      const {user} = renderTakeBearingField({allowManualOverride: false});

      await user.click(screen.getByRole('button', {name: /take bearing/i}));
      expect(screen.getByTestId('live-bearing-readout')).toBeInTheDocument();
      expect(
        screen.queryByRole('button', {name: /enter manually/i})
      ).not.toBeInTheDocument();
    });
  });

  describe('Case B: no hardware compass', () => {
    beforeEach(() => {
      mockState.availability = 'unavailable';
    });

    it('shows a warning alert and validates manual input before submitting to the status display', async () => {
      const {user, setFieldDataCalls} = renderTakeBearingField({precision: 1});

      expect(screen.getByTestId('no-compass-warning')).toBeInTheDocument();
      expect(
        screen.queryByRole('button', {name: /use device compass/i})
      ).not.toBeInTheDocument();

      const input = screen.getByLabelText('Manual bearing in degrees');
      const submitBtn = screen.getByRole('button', {name: /submit/i});
      const clearBtn = screen.getByRole('button', {name: /clear/i});

      expect(submitBtn).toBeDisabled();

      // Out-of-range value shows validation error and keeps Submit disabled
      await user.type(input, '400');
      expect(
        screen.getByText(/bearing must be between 0 and 360/i)
      ).toBeInTheDocument();
      expect(submitBtn).toBeDisabled();

      // Clear returns to the action button without touching the empty field
      await user.click(clearBtn);
      expect(
        screen.queryByLabelText('Manual bearing in degrees')
      ).not.toBeInTheDocument();
      expect(setFieldDataCalls).toEqual([]);

      // With no compass, the action button reopens an empty manual input
      await user.click(screen.getByRole('button', {name: /take bearing/i}));
      expect(screen.getByLabelText('Manual bearing in degrees')).toHaveValue(
        null
      );

      // Valid value submits as a structured BearingValue JSON and shows the same status display
      await user.type(
        screen.getByLabelText('Manual bearing in degrees'),
        '270.44'
      );
      expect(screen.getByRole('button', {name: /submit/i})).toBeEnabled();
      await user.click(screen.getByRole('button', {name: /submit/i}));

      expect(setFieldDataCalls).toEqual([
        {value: 270.4, source: 'manual', type: 'unknown'},
      ]);
      expect(screen.getByTestId('bearing-status-display')).toBeInTheDocument();
      expect(screen.getByTestId('captured-bearing-value')).toHaveTextContent(
        '270.4° West'
      );
      expect(
        screen.queryByTestId('bearing-direction-arrow')
      ).not.toBeInTheDocument();
    });

    it('allows updating and cancelling manual bearing from the status display', async () => {
      const {user, setFieldDataCalls} = renderTakeBearingField({
        precision: 0,
        initialValue: {value: 180, source: 'manual', type: 'unknown'},
      });

      expect(screen.getByTestId('captured-bearing-value')).toHaveTextContent(
        '180° South'
      );

      await user.click(screen.getByRole('button', {name: /update bearing/i}));
      expect(screen.getByTestId('no-compass-warning')).toBeInTheDocument();

      await user.click(screen.getByRole('button', {name: /cancel/i}));
      expect(screen.getByTestId('captured-bearing-value')).toHaveTextContent(
        '180° South'
      );
      expect(setFieldDataCalls).toEqual([]);
    });

    it('clears a saved bearing while editing it and returns to the action button', async () => {
      const {user, setFieldDataCalls, handleBlur} = renderTakeBearingField({
        initialValue: {value: 180, source: 'manual', type: 'unknown'},
      });

      await user.click(screen.getByRole('button', {name: /update bearing/i}));
      await user.click(screen.getByRole('button', {name: /clear/i}));

      expect(setFieldDataCalls).toEqual([null]);
      expect(handleBlur).toHaveBeenCalled();
      expect(
        screen.getByRole('button', {name: /take bearing/i})
      ).toBeInTheDocument();
    });

    it('treats checking availability as unavailable until proven available', () => {
      mockState.availability = 'checking';
      renderTakeBearingField();

      expect(screen.getByTestId('no-compass-warning')).toBeInTheDocument();
      expect(
        screen.queryByRole('button', {name: /take bearing/i})
      ).not.toBeInTheDocument();
    });
  });

  describe('Case C: compass present but not usable', () => {
    const setSilent = (status: DeviceHeadingStatus) => {
      mockState.heading = {
        headingDeg: null,
        source: null,
        reference: null,
        status,
        requestWebPermission: vi.fn(),
      };
    };
    const setLive = () => {
      mockState.heading = {
        headingDeg: 142.46,
        source: 'compass',
        reference: 'magnetic',
        status: 'listening',
        requestWebPermission: vi.fn(),
      };
    };
    const click = async (name: RegExp) => {
      fireEvent.click(screen.getByRole('button', {name}));
      // Flush the requestWebCompassPermission promise.
      await act(async () => {
        await Promise.resolve();
      });
    };
    const advance = (ms: number) =>
      act(() => {
        vi.advanceTimersByTime(ms);
      });

    beforeEach(() => {
      vi.useFakeTimers();
    });

    it('does not time out while a native permission prompt is open', async () => {
      setSilent('starting');
      renderTakeBearingField();
      await click(/take bearing/i);

      advance(COMPASS_NO_SIGNAL_TIMEOUT_MS * 30);

      expect(screen.getByText(/starting compass/i)).toBeInTheDocument();
      expect(
        screen.queryByLabelText('Manual bearing in degrees')
      ).not.toBeInTheDocument();
      expect(mockState.writeCachedCompassAvailability).not.toHaveBeenCalled();
    });

    it('falls back when no signal arrives without marking hardware unavailable, and can retry', async () => {
      setSilent('listening');
      renderTakeBearingField();
      await click(/take bearing/i);
      expect(
        screen.getByText(/listening for compass bearing/i)
      ).toBeInTheDocument();

      advance(COMPASS_NO_SIGNAL_TIMEOUT_MS);

      expect(
        screen.getByTestId('compass-no-signal-warning')
      ).toBeInTheDocument();
      expect(
        screen.getByLabelText('Manual bearing in degrees')
      ).toBeInTheDocument();
      expect(mockState.writeCachedCompassAvailability).not.toHaveBeenCalled();

      setLive();
      await click(/use device compass/i);
      expect(screen.getByTestId('live-bearing-readout')).toBeInTheDocument();
      // The working signal clears the fallback, so Cancel returns to the start.
      await click(/cancel/i);
      expect(
        screen.getByRole('button', {name: /take bearing/i})
      ).toBeInTheDocument();
    });

    it('clears a no-signal fallback to the action button, which retries the compass', async () => {
      setSilent('listening');
      renderTakeBearingField();
      await click(/take bearing/i);
      advance(COMPASS_NO_SIGNAL_TIMEOUT_MS);

      await click(/clear/i);
      expect(
        screen.queryByTestId('compass-no-signal-warning')
      ).not.toBeInTheDocument();

      setLive();
      await click(/take bearing/i);
      expect(screen.getByTestId('live-bearing-readout')).toBeInTheDocument();
    });

    it('explains denied native permission and recovers once it is granted', async () => {
      setSilent('permission-denied');
      renderTakeBearingField();
      await click(/take bearing/i);

      expect(
        screen.getByTestId('compass-permission-warning')
      ).toBeInTheDocument();
      expect(
        screen.queryByTestId('no-compass-warning')
      ).not.toBeInTheDocument();
      expect(mockState.writeCachedCompassAvailability).not.toHaveBeenCalled();

      setLive();
      await click(/use device compass/i);
      expect(screen.getByTestId('live-bearing-readout')).toBeInTheDocument();
    });

    it('explains denied browser permission and keeps the retry button', async () => {
      setSilent('listening');
      mockState.requestWebCompassPermission.mockResolvedValue('denied');
      renderTakeBearingField();
      await click(/take bearing/i);

      expect(
        screen.getByTestId('compass-permission-warning')
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', {name: /use device compass/i})
      ).toBeInTheDocument();
    });

    it('shares the fallback with fields mounted later in the session', async () => {
      setSilent('listening');
      const first = renderTakeBearingField();
      await click(/take bearing/i);
      advance(COMPASS_NO_SIGNAL_TIMEOUT_MS);
      first.unmount();

      renderTakeBearingField();
      expect(
        screen.getByTestId('compass-no-signal-warning')
      ).toBeInTheDocument();
    });

    it('persists unavailable only when startup confirms missing hardware', async () => {
      setSilent('unavailable');
      renderTakeBearingField();
      await click(/take bearing/i);

      expect(mockState.writeCachedCompassAvailability).toHaveBeenCalledWith(
        'unavailable'
      );
    });
  });

  describe('View-only renderer', () => {
    it('renders bearing from BearingValue JSON, word-based direction, and directional arrow', () => {
      const ViewComponent = takeBearingFieldSpec.view.component;
      render(
        <ViewComponent
          value={{value: 45, source: 'device-compass', type: 'magnetic'}}
          config={{}}
          attachments={[]}
          renderContext={{} as never}
        />
      );

      expect(screen.getByText('45° (North-East)')).toBeInTheDocument();
      expect(screen.getByTestId('bearing-direction-arrow')).toHaveAttribute(
        'data-bearing',
        '45'
      );
    });

    it('rounds displayed bearing to the configured precision from renderContext', () => {
      const ViewComponent = takeBearingFieldSpec.view.component;
      render(
        <ViewComponent
          value={{
            value: 142.456789123,
            source: 'device-compass',
            type: 'magnetic',
          }}
          config={{}}
          attachments={[]}
          renderContext={
            {
              fieldId: 'bearing-1',
              uiSpecification: {
                fields: {
                  'bearing-1': {
                    'component-parameters': {precision: 1},
                  },
                },
              },
            } as never
          }
        />
      );

      expect(screen.getByText('142.5° (South-East)')).toBeInTheDocument();
    });

    it('renders empty placeholder when value is null', () => {
      const ViewComponent = takeBearingFieldSpec.view.component;
      render(
        <ViewComponent
          value={null}
          config={{}}
          attachments={[]}
          renderContext={{} as never}
        />
      );

      expect(screen.getByText(/no response provided/i)).toBeInTheDocument();
    });
  });
});
