// SPDX-License-Identifier: Apache-2.0

import {ThemeProvider} from '@mui/material/styles';
import {fireEvent, render, screen, within} from '@testing-library/react';
import {ReactNode} from 'react';
import {Provider} from 'react-redux';
import {describe, expect, it, vi} from 'vitest';
import {
  createDesignerStore,
  type DesignerStore,
} from '../../createDesignerStore';
import {getFieldSpec} from '../../fields';
import {DesignerEditingProvider} from '../../state/editing-context';
import {
  CURRENT_NOTEBOOK_UI_SCHEMA_VERSION,
  type FieldType,
} from '../../state/initial';
import {loaded} from '../../store/slices/uiSpec';
import globalTheme from '../../theme/index';
import {AggregateFieldEditor} from './AggregateFieldEditor';

vi.mock('../mdx-editor', () => ({
  MdxEditor: () => null,
}));

const FIELD_ID = 'aggregate_1';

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

const spec = (
  type: string,
  name: string,
  label: string,
  params: object = {}
): FieldType => {
  const field = getFieldSpec(type);
  Object.assign(field['component-parameters'], {name, label, ...params});
  return field;
};

// Site holds Reading children; the aggregate is on Site.
function renderEditor(aggregateParams: object = {}) {
  const store = createDesignerStore();
  store.dispatch(
    loaded({
      fields: {
        readings: spec('RelatedRecordSelector', 'readings', 'Readings', {
          related_type: 'Reading',
          relation_type: 'faims-core::Child',
          multiple: true,
        }),
        tolerance: spec('NumberField', 'tolerance', 'Tolerance'),
        [FIELD_ID]: spec('AggregateField', FIELD_ID, 'Mean depth', {
          ...aggregateParams,
        }),
        depth: spec('NumberField', 'depth', 'Depth'),
        minutes: spec('NumberField', 'minutes', 'Minutes'),
        note: spec('TextField', 'note', 'Note'),
      },
      views: {
        siteMain: {
          label: 'Main',
          fields: ['readings', 'tolerance', FIELD_ID],
        },
        readingMain: {label: 'Main', fields: ['depth', 'minutes', 'note']},
      },
      viewsets: {
        Site: {label: 'Site', views: ['siteMain'], summary_fields: []},
        Reading: {label: 'Reading', views: ['readingMain'], summary_fields: []},
      },
      visible_types: ['Site'],
      settings: {showQrCodeButton: false},
      schemaVersion: CURRENT_NOTEBOOK_UI_SCHEMA_VERSION,
    })
  );
  render(
    <WithProviders store={store}>
      <AggregateFieldEditor
        fieldName={FIELD_ID}
        viewId="siteMain"
        viewsetId="Site"
      />
    </WithProviders>
  );
  const params = () =>
    store.getState().notebook.uiSpec.present.fields[FIELD_ID][
      'component-parameters'
    ];
  return {params};
}

/** The text input inside one of the editor's field pickers. */
const picker = (testId: string) =>
  within(screen.getByTestId(testId)).getByRole('combobox');

/** Opens a field picker and chooses the option with this label. */
const choose = (testId: string, label: string) => {
  const input = picker(testId);
  fireEvent.mouseDown(input);
  fireEvent.click(screen.getByRole('option', {name: new RegExp(label)}));
};

const chooseFunction = (label: RegExp) => {
  fireEvent.mouseDown(
    within(screen.getByTestId('aggregate-function-select')).getByRole(
      'combobox'
    )
  );
  fireEvent.click(screen.getByRole('option', {name: label}));
};

describe('AggregateFieldEditor', () => {
  it('starts with the mean and waits for a relation before the value field', () => {
    const {params} = renderEditor();
    expect(params().aggregate).toBe('mean');
    expect(picker('aggregate-child-select')).toHaveProperty('disabled', true);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('stores the relation field, then the value field on the linked form', () => {
    const {params} = renderEditor();
    choose('aggregate-relation-select', 'Readings');
    expect(params().relationFieldId).toBe('readings');

    const input = picker('aggregate-child-select');
    expect(input).toHaveProperty('disabled', false);
    fireEvent.mouseDown(input);
    // Number fields of the linked form only.
    expect(screen.getByRole('option', {name: /Depth/})).toBeTruthy();
    expect(screen.queryByRole('option', {name: /Note/})).toBeNull();
    expect(screen.queryByRole('option', {name: /Tolerance/})).toBeNull();
    fireEvent.click(screen.getByRole('option', {name: /Depth/}));
    expect(params().childFieldId).toBe('depth');
  });

  it('stores the chosen function', () => {
    const {params} = renderEditor();
    chooseFunction(/^Sum$/);
    expect(params().aggregate).toBe('sum');
  });

  it('offers an ordering field only to functions that read in order', () => {
    renderEditor({relationFieldId: 'readings', childFieldId: 'depth'});
    expect(screen.queryByTestId('aggregate-order-select')).toBeNull();
    chooseFunction(/Last record/);
    expect(screen.getByTestId('aggregate-order-select')).toBeTruthy();
    expect(screen.queryByTestId('aggregate-tolerance-select')).toBeNull();
  });

  it('asks a settled value for its ordering, tolerance and gap', () => {
    const {params} = renderEditor({
      relationFieldId: 'readings',
      childFieldId: 'depth',
    });
    chooseFunction(/settled/);
    expect(screen.getAllByRole('alert')).toHaveLength(2);

    choose('aggregate-order-select', 'Minutes');
    choose('aggregate-tolerance-select', 'Tolerance');
    fireEvent.change(
      within(screen.getByTestId('aggregate-gap-input')).getByRole('spinbutton'),
      {target: {value: '10'}}
    );

    expect(params()).toMatchObject({
      aggregate: 'settled',
      orderByFieldId: 'minutes',
      toleranceFieldId: 'tolerance',
      minimumOrderGap: 10,
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('removes the gap when the input is cleared', () => {
    const {params} = renderEditor({
      relationFieldId: 'readings',
      childFieldId: 'depth',
      orderByFieldId: 'minutes',
      toleranceFieldId: 'tolerance',
      minimumOrderGap: 10,
      aggregate: 'settled',
    });
    fireEvent.change(
      within(screen.getByTestId('aggregate-gap-input')).getByRole('spinbutton'),
      {target: {value: ''}}
    );
    expect('minimumOrderGap' in params()).toBe(false);
  });

  it('warns when the value field is not on the linked form', () => {
    renderEditor({
      relationFieldId: 'readings',
      childFieldId: 'deleted',
      aggregate: 'mean',
    });
    expect(screen.getByRole('alert').textContent).toContain(
      'no longer exists on the linked form'
    );
  });
});
