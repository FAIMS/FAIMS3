// SPDX-License-Identifier: Apache-2.0

import {ThemeProvider} from '@mui/material/styles';
import {fireEvent, render, screen} from '@testing-library/react';
import {ReactNode} from 'react';
import {Provider} from 'react-redux';
import {describe, expect, it, vi} from 'vitest';
import {
  createDesignerStore,
  type DesignerStore,
} from '../../createDesignerStore';
import {getFieldSpec} from '../../fields';
import {DesignerEditingProvider} from '../../state/editing-context';
import {CURRENT_NOTEBOOK_UI_SCHEMA_VERSION} from '../../state/initial';
import {loaded} from '../../store/slices/uiSpec';
import globalTheme from '../../theme/index';
import {TakeBearingFieldEditor} from './TakeBearingFieldEditor';

vi.mock('../mdx-editor', () => ({
  MdxEditor: () => null,
}));

const FIELD_ID = 'bearing_field_1';

const WithProviders = ({
  children,
  store,
}: {
  children: ReactNode;
  store: DesignerStore;
}) => (
  <ThemeProvider theme={globalTheme}>
    <Provider store={store}>
      <DesignerEditingProvider value={{}}>{children}</DesignerEditingProvider>
    </Provider>
  </ThemeProvider>
);

function createStoreWithTakeBearing() {
  const store = createDesignerStore();
  const field = getFieldSpec('TakeBearing');
  field['component-parameters'].name = FIELD_ID;

  store.dispatch(
    loaded({
      fields: {[FIELD_ID]: field},
      views: {
        sectionA: {label: 'Section A', fields: [FIELD_ID]},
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
}

describe('TakeBearingFieldEditor', () => {
  it('renders precision dropdown and updates precision in store', () => {
    const store = createStoreWithTakeBearing();

    render(
      <WithProviders store={store}>
        <TakeBearingFieldEditor fieldName={FIELD_ID} />
      </WithProviders>
    );

    expect(
      store.getState().notebook.uiSpec.present.fields[FIELD_ID][
        'component-parameters'
      ].precision
    ).toBe(0);

    const selectTrigger = screen.getByRole('combobox');
    fireEvent.mouseDown(selectTrigger);
    fireEvent.click(
      screen.getByRole('option', {name: /1 — Tenths of a degree/i})
    );

    expect(
      store.getState().notebook.uiSpec.present.fields[FIELD_ID][
        'component-parameters'
      ].precision
    ).toBe(1);

    fireEvent.mouseDown(selectTrigger);
    fireEvent.click(
      screen.getByRole('option', {name: /3 — Thousandths of a degree/i})
    );

    expect(
      store.getState().notebook.uiSpec.present.fields[FIELD_ID][
        'component-parameters'
      ].precision
    ).toBe(3);
  });

  it('defaults allowManualOverride to true and updates store when toggled', () => {
    const store = createStoreWithTakeBearing();

    render(
      <WithProviders store={store}>
        <TakeBearingFieldEditor fieldName={FIELD_ID} />
      </WithProviders>
    );

    const checkbox = screen.getByRole('checkbox', {
      name: /allow manual override/i,
    }) as HTMLInputElement;
    expect(checkbox.checked).toBe(true);
    expect(
      store.getState().notebook.uiSpec.present.fields[FIELD_ID][
        'component-parameters'
      ].allowManualOverride
    ).toBe(true);

    fireEvent.click(checkbox);
    expect(checkbox.checked).toBe(false);
    expect(
      store.getState().notebook.uiSpec.present.fields[FIELD_ID][
        'component-parameters'
      ].allowManualOverride
    ).toBe(false);
  });
});
