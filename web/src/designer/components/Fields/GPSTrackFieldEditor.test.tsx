// SPDX-License-Identifier: Apache-2.0
import {
  GPS_TRACK_MAX_POINTS_CEILING,
  GPS_TRACK_MAX_POINTS_FLOOR,
} from '@faims3/build-config';
import {MAX_GPS_MAX_POINTS, MIN_GPS_MAX_POINTS} from '@faims3/forms';
import {ThemeProvider} from '@mui/material/styles';
import {fireEvent, render, screen} from '@testing-library/react';
import {ReactNode} from 'react';
import {Provider} from 'react-redux';
import {describe, expect, it, vi} from 'vitest';
import {config} from '../../buildconfig';
import {createDesignerStore} from '../../createDesignerStore';
import {getFieldSpec} from '../../fields';
import {CURRENT_NOTEBOOK_UI_SCHEMA_VERSION} from '../../state/initial';
import {loaded} from '../../store/slices/uiSpec';
import globalTheme from '../../theme/index';
import {GPSTrackFieldEditor} from './GPSTrackFieldEditor';

vi.mock('../mdx-editor', () => ({
  MdxEditor: () => null,
}));

const TRACK_FIELD_ID = 'gps-track-field';

const WithProviders = ({
  children,
  store,
}: {
  children: ReactNode;
  store: ReturnType<typeof createDesignerStore>;
}) => (
  <ThemeProvider theme={globalTheme}>
    <Provider store={store}>{children}</Provider>
  </ThemeProvider>
);

const createStoreWithGPSTrack = () => {
  const store = createDesignerStore();
  const gpsTrack = getFieldSpec('GPSTrack');
  gpsTrack['component-parameters'].name = TRACK_FIELD_ID;

  store.dispatch(
    loaded({
      fields: {[TRACK_FIELD_ID]: gpsTrack},
      views: {
        sectionA: {label: 'Section A', fields: [TRACK_FIELD_ID]},
      },
      viewsets: {
        formA: {label: 'Form A', views: ['sectionA'], summary_fields: []},
      },
      visible_types: ['formA'],
      settings: {showQrCodeButton: false},
      schemaVersion: CURRENT_NOTEBOOK_UI_SCHEMA_VERSION,
    })
  );
  return store;
};

describe('GPSTrackFieldEditor', () => {
  it('updates refresh rate, auto-save interval, min distance, and high accuracy in uiSpec', () => {
    const store = createStoreWithGPSTrack();

    render(
      <WithProviders store={store}>
        <GPSTrackFieldEditor fieldName={TRACK_FIELD_ID} />
      </WithProviders>
    );

    const refreshInput = screen.getByLabelText('Refresh Rate (seconds)');
    fireEvent.change(refreshInput, {target: {value: '10'}});

    const saveInput = screen.getByLabelText('Auto-Save Interval (seconds)');
    fireEvent.change(saveInput, {target: {value: '45'}});

    const minDistInput = screen.getByLabelText(
      'Minimum Distance Filter (meters)'
    );
    fireEvent.change(minDistInput, {target: {value: '5'}});

    fireEvent.change(screen.getByLabelText('Maximum Points'), {
      target: {value: '720'},
    });
    expect(screen.getByText(/at least 2 hours/)).toBeTruthy();

    const highAccSwitch = screen.getByRole('switch', {
      name: /Enable high-accuracy GPS/i,
    });
    fireEvent.click(highAccSwitch);

    const updatedParams = store.getState().notebook.uiSpec.present.fields[
      TRACK_FIELD_ID
    ]['component-parameters'] as Record<string, unknown>;

    expect(updatedParams.refreshRateSeconds).toBe(10);
    expect(updatedParams.saveIntervalSeconds).toBe(45);
    expect(updatedParams.minDistanceMeters).toBe(5);
    expect(updatedParams.maxPoints).toBe(720);
    expect(updatedParams.enableHighAccuracy).toBe(false);
  });

  it('only limits the auto-save interval once typing is finished', () => {
    const store = createStoreWithGPSTrack();
    render(
      <WithProviders store={store}>
        <GPSTrackFieldEditor fieldName={TRACK_FIELD_ID} />
      </WithProviders>
    );
    const input = screen.getByLabelText<HTMLInputElement>(
      'Auto-Save Interval (seconds)'
    );
    const saved = () =>
      (
        store.getState().notebook.uiSpec.present.fields[TRACK_FIELD_ID][
          'component-parameters'
        ] as Record<string, unknown>
      ).saveIntervalSeconds;

    // The first digit of 120 is below the minimum, and must be left alone
    fireEvent.change(input, {target: {value: '1'}});
    expect(input.value).toBe('1');
    expect(saved()).toBe(30);
    fireEvent.change(input, {target: {value: '120'}});
    expect(saved()).toBe(120);

    fireEvent.change(input, {target: {value: '2'}});
    fireEvent.blur(input);
    expect(saved()).toBe(5);
    expect(input.value).toBe('5');

    fireEvent.change(input, {target: {value: ''}});
    fireEvent.blur(input);
    expect(saved()).toBe(5);
    expect(input.value).toBe('5');
  });

  it('keeps the point limit within the deployment cap', () => {
    const original = config.gpsTrackMaxPoints;
    config.gpsTrackMaxPoints = 1000;
    try {
      const store = createStoreWithGPSTrack();
      render(
        <WithProviders store={store}>
          <GPSTrackFieldEditor fieldName={TRACK_FIELD_ID} />
        </WithProviders>
      );
      const input = screen.getByLabelText<HTMLInputElement>('Maximum Points');
      // The field's own 5760 is over the cap
      expect(input.value).toBe('1000');

      fireEvent.change(input, {target: {value: '500'}});
      fireEvent.change(input, {target: {value: '9000'}});
      fireEvent.blur(input);
      expect(
        store.getState().notebook.uiSpec.present.fields[TRACK_FIELD_ID][
          'component-parameters'
        ]
      ).toMatchObject({maxPoints: 1000});
    } finally {
      config.gpsTrackMaxPoints = original;
    }
  });

  // The forms library does not depend on build-config, so has its own copy
  it('accepts the same range of points as the deployment setting', () => {
    expect([MIN_GPS_MAX_POINTS, MAX_GPS_MAX_POINTS]).toEqual([
      GPS_TRACK_MAX_POINTS_FLOOR,
      GPS_TRACK_MAX_POINTS_CEILING,
    ]);
  });
});
