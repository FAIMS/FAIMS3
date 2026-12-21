// SPDX-License-Identifier: Apache-2.0
import '@testing-library/jest-dom/vitest';
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {useState} from 'react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import type {CompassAvailability} from '../../../hooks/useCompassAvailability';
import type {DeviceHeading} from '../../../hooks/useDeviceHeading';

const mockState = vi.hoisted(() => ({
  availability: 'available' as CompassAvailability,
  heading: {
    headingDeg: 142.46 as number | null,
    source: 'compass' as 'compass' | null,
    reference: 'magnetic' as 'true' | 'magnetic' | null,
    requestWebPermission: vi.fn(),
  } satisfies DeviceHeading,
  requestWebCompassPermission: vi.fn(
    async (): Promise<'granted' | 'denied' | 'not-required'> => 'not-required'
  ),
  useDeviceHeadingCalls: 0,
}));

vi.mock('../../../hooks/useCompassAvailability', () => ({
  useCompassAvailability: () => mockState.availability,
  requestWebCompassPermission: () => mockState.requestWebCompassPermission(),
}));

vi.mock('../../../hooks/useDeviceHeading', () => ({
  useDeviceHeading: () => {
    mockState.useDeviceHeadingCalls += 1;
    return mockState.heading;
  },
}));

import {takeBearingFieldSpec} from '.';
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
  initialValue?: number | null;
  disabled?: boolean;
};

function renderTakeBearingField({
  precision = 0,
  buttonLabelText,
  initialValue = null,
  disabled = false,
}: RenderParams = {}) {
  const setFieldDataCalls: Array<number | null> = [];
  const handleBlur = vi.fn();
  const user = userEvent.setup();

  const Wrapper = () => {
    const [value, setValue] = useState<number | null>(initialValue);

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
        state={{value: {data: value}, meta: {errors: []}} as never}
        setFieldData={(next: unknown) => {
          const typed = next === null ? null : (next as number);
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
  it('registers as faims-custom::TakeBearing returning faims-core::Number', () => {
    expect(takeBearingFieldSpec.namespace).toBe('faims-custom');
    expect(takeBearingFieldSpec.name).toBe('TakeBearing');
    expect(takeBearingFieldSpec.returns).toBe('faims-core::Number');
  });

  it('validates numeric bearings in [0, 360]', () => {
    const schema = takeBearingFieldSpec.fieldDataSchemaFunction!({});
    expect(schema.safeParse(0).success).toBe(true);
    expect(schema.safeParse(180.5).success).toBe(true);
    expect(schema.safeParse(360).success).toBe(true);
    expect(schema.safeParse(-0.1).success).toBe(false);
    expect(schema.safeParse(360.1).success).toBe(false);
    expect(schema.safeParse('90').success).toBe(false);
  });
});

describe('TakeBearing component', () => {
  beforeEach(() => {
    mockState.availability = 'available';
    mockState.heading = {
      headingDeg: 142.46,
      source: 'compass',
      reference: 'magnetic',
      requestWebPermission: vi.fn(),
    };
    mockState.requestWebCompassPermission.mockResolvedValue('not-required');
    mockState.useDeviceHeadingCalls = 0;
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

    it('confirms the live bearing as a number and shows the captured status display', async () => {
      const {user, setFieldDataCalls, handleBlur} = renderTakeBearingField({
        precision: 1,
      });

      await user.click(screen.getByRole('button', {name: /take bearing/i}));
      await user.click(screen.getByRole('button', {name: /confirm/i}));

      expect(setFieldDataCalls).toEqual([142.5]);
      expect(typeof setFieldDataCalls[0]).toBe('number');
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

    it('supports updating a captured bearing and cancelling back to the previous value', async () => {
      const {user, setFieldDataCalls} = renderTakeBearingField({
        precision: 0,
        initialValue: 90,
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
      expect(setFieldDataCalls).toEqual([142]);
      expect(screen.getByTestId('captured-bearing-value')).toHaveTextContent(
        '142° South-East'
      );
    });
  });

  describe('Case B: no hardware compass', () => {
    beforeEach(() => {
      mockState.availability = 'unavailable';
    });

    it('shows a warning alert and validates manual input before submitting to the status display', async () => {
      const {user, setFieldDataCalls} = renderTakeBearingField({precision: 1});

      expect(screen.getByTestId('no-compass-warning')).toBeInTheDocument();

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

      // Clear empties the input
      await user.click(clearBtn);
      expect(input).toHaveValue(null);

      // Valid value submits as a rounded number and shows the same status display
      await user.type(input, '270.44');
      expect(submitBtn).toBeEnabled();
      await user.click(submitBtn);

      expect(setFieldDataCalls).toEqual([270.4]);
      expect(typeof setFieldDataCalls[0]).toBe('number');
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
        initialValue: 180,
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
  });

  describe('View-only renderer', () => {
    it('renders bearing, word-based direction, and directional arrow', () => {
      const ViewComponent = takeBearingFieldSpec.view.component;
      render(<ViewComponent value={45} config={{}} />);

      expect(screen.getByText('45° (North-East)')).toBeInTheDocument();
      expect(screen.getByTestId('bearing-direction-arrow')).toHaveAttribute(
        'data-bearing',
        '45'
      );
    });

    it('renders empty placeholder when value is null', () => {
      const ViewComponent = takeBearingFieldSpec.view.component;
      render(<ViewComponent value={null} config={{}} />);

      expect(screen.getByText(/no response provided/i)).toBeInTheDocument();
    });
  });
});
