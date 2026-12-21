// SPDX-License-Identifier: Apache-2.0
import {ThemeProvider} from '@mui/material/styles';
import {fireEvent, render, screen} from '@testing-library/react';
import {ReactNode} from 'react';
import {Provider} from 'react-redux';
import {describe, expect, it, vi} from 'vitest';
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
    expect(updatedParams.enableHighAccuracy).toBe(false);
  });
});
