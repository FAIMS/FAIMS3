// SPDX-License-Identifier: Apache-2.0
/**
 * Field delete warns when the field existed at designer open and records exist.
 * Collapsed field headers also show an Error chip for semantic validation failures.
 */

import {DndContext} from '@dnd-kit/core';
import {SortableContext, verticalListSortingStrategy} from '@dnd-kit/sortable';
import {ThemeProvider} from '@mui/material/styles';
import {fireEvent, render, screen} from '@testing-library/react';
import {ReactNode} from 'react';
import {Provider} from 'react-redux';
import {describe, expect, it, vi} from 'vitest';
import {createDesignerStore, type DesignerStore} from '../createDesignerStore';
import {getFieldSpec} from '../fields';
import {DesignerEditingProvider} from '../state/editing-context';
import {useAppSelector} from '../state/hooks';
import {CURRENT_NOTEBOOK_UI_SCHEMA_VERSION} from '../state/initial';
import {loaded} from '../store/slices/uiSpec';
import globalTheme from '../theme/index';
import {FieldEditor} from './field-editor';

vi.mock('./mdx-editor', () => ({
  MdxEditor: () => null,
}));

const STORAGE_ID = 'f_abc123';
const DESIGNER_ID = 'designer-id-1';

const WithProviders = ({
  children,
  store,
  existingRecordCount,
  originalFieldIdentifiers,
}: {
  children: ReactNode;
  store: DesignerStore;
  existingRecordCount?: number;
  originalFieldIdentifiers?: ReadonlySet<string>;
}) => (
  <ThemeProvider theme={globalTheme}>
    <Provider store={store}>
      <DesignerEditingProvider
        value={{existingRecordCount, originalFieldIdentifiers}}
      >
        <DndContext>
          <SortableContext
            items={[STORAGE_ID]}
            strategy={verticalListSortingStrategy}
          >
            {children}
          </SortableContext>
        </DndContext>
      </DesignerEditingProvider>
    </Provider>
  </ThemeProvider>
);

function storeWithTextField() {
  const store = createDesignerStore();
  const field = getFieldSpec('TextField');
  field['component-parameters'].name = STORAGE_ID;
  field['component-parameters'].label = 'Site Name';
  field.exportName = 'Site-Name';
  field.designerIdentifier = DESIGNER_ID;

  store.dispatch(
    loaded({
      fields: {[STORAGE_ID]: field},
      views: {
        sectionA: {label: 'Section A', fields: [STORAGE_ID]},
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

function FieldEditorIfPresent() {
  const field = useAppSelector(
    state => state.notebook.uiSpec.present.fields[STORAGE_ID]
  );
  if (!field) return null;
  return (
    <FieldEditor
      designerIdentifier={DESIGNER_ID}
      fieldName={STORAGE_ID}
      viewSetId="formA"
      viewId="sectionA"
      expanded={false}
      addFieldCallback={() => {}}
      onExpandedChange={() => {}}
      moveFieldCallback={() => {}}
    />
  );
}

function renderEditor(
  store: DesignerStore,
  editing: {
    existingRecordCount?: number;
    originalFieldIdentifiers?: ReadonlySet<string>;
  }
) {
  return render(
    <WithProviders store={store} {...editing}>
      <FieldEditorIfPresent />
    </WithProviders>
  );
}

describe('FieldEditor delete existing-record warning', () => {
  it('warns when the field existed at open and records exist', () => {
    const store = storeWithTextField();
    renderEditor(store, {
      existingRecordCount: 3,
      originalFieldIdentifiers: new Set([DESIGNER_ID]),
    });

    fireEvent.click(screen.getByLabelText('delete'));

    expect(screen.getByText('Delete field?')).toBeTruthy();
    expect(screen.getByText(/3 existing records/i)).toBeTruthy();
    expect(
      store.getState().notebook.uiSpec.present.fields[STORAGE_ID]
    ).toBeDefined();
  });

  it('deletes after the existing-record warning is confirmed', () => {
    const store = storeWithTextField();
    renderEditor(store, {
      existingRecordCount: 1,
      originalFieldIdentifiers: new Set([DESIGNER_ID]),
    });

    fireEvent.click(screen.getByLabelText('delete'));
    expect(screen.getByText(/1 existing record/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', {name: 'Delete'}));

    expect(
      store.getState().notebook.uiSpec.present.fields[STORAGE_ID]
    ).toBeUndefined();
  });

  it('deletes immediately for a field added this session', () => {
    const store = storeWithTextField();
    renderEditor(store, {
      existingRecordCount: 5,
      originalFieldIdentifiers: new Set<string>(),
    });

    fireEvent.click(screen.getByLabelText('delete'));

    expect(screen.queryByText('Delete field?')).toBeNull();
    expect(
      store.getState().notebook.uiSpec.present.fields[STORAGE_ID]
    ).toBeUndefined();
  });

  it('deletes immediately when there are no existing records', () => {
    const store = storeWithTextField();
    renderEditor(store, {
      existingRecordCount: 0,
      originalFieldIdentifiers: new Set([DESIGNER_ID]),
    });

    fireEvent.click(screen.getByLabelText('delete'));

    expect(screen.queryByText('Delete field?')).toBeNull();
    expect(
      store.getState().notebook.uiSpec.present.fields[STORAGE_ID]
    ).toBeUndefined();
  });
});

describe('FieldEditor header error chip', () => {
  const buildStoreWithFields = (
    fields: Record<string, ReturnType<typeof getFieldSpec>>,
    extraViewsets?: Record<
      string,
      {label: string; views: string[]; summary_fields: string[]}
    >
  ) => {
    const store = createDesignerStore();
    store.dispatch(
      loaded({
        fields,
        views: {
          sectionA: {label: 'Section A', fields: Object.keys(fields)},
        },
        viewsets: {
          formA: {label: 'Form A', views: ['sectionA'], summary_fields: []},
          ...extraViewsets,
        },
        visible_types: ['formA'],
        settings: {showQrCodeButton: false},
        schemaVersion: CURRENT_NOTEBOOK_UI_SCHEMA_VERSION,
      })
    );
    return store;
  };

  it('does not show an Error chip on a valid collapsed field', () => {
    const store = storeWithTextField();
    renderEditor(store, {});
    expect(screen.queryByTestId('field-error-chip')).toBeNull();
  });

  it('shows a red Error chip when a computed field has an expression error (even when collapsed)', () => {
    const computed = getFieldSpec('ComputedNumber');
    computed['component-parameters'].name = STORAGE_ID;
    computed['component-parameters'].label = 'Total';
    computed['component-parameters'].expression = '{missing_field} + 1';
    computed.designerIdentifier = DESIGNER_ID;

    const store = buildStoreWithFields({[STORAGE_ID]: computed});
    renderEditor(store, {});

    const chip = screen.getByTestId('field-error-chip');
    expect(chip.textContent).toContain('Error');
  });

  it('shows an Error chip for an invalid fixed-vocab comparison, and clears when using the ref default', () => {
    const damage = getFieldSpec('Select');
    damage['component-parameters'].name = 'f_damage';
    damage['component-parameters'].label = 'Damage Level';
    damage['component-parameters'].ElementProps = {
      options: [
        {value: 'Low', label: 'Low'},
        {value: 'High', label: 'High'},
      ],
      enableOtherOption: false,
    };

    const computedBad = getFieldSpec('ComputedText');
    computedBad['component-parameters'].name = STORAGE_ID;
    computedBad['component-parameters'].label = 'Status';
    computedBad['component-parameters'].expression =
      "{f_damage} == 'not answered' ? 'Missing' : 'Set'";
    computedBad.designerIdentifier = DESIGNER_ID;

    const badStore = buildStoreWithFields({
      f_damage: damage,
      [STORAGE_ID]: computedBad,
    });
    const {unmount} = renderEditor(badStore, {});
    expect(screen.getByTestId('field-error-chip').textContent).toContain(
      'Error'
    );
    unmount();

    const computedWithDefault = getFieldSpec('ComputedText');
    computedWithDefault['component-parameters'].name = STORAGE_ID;
    computedWithDefault['component-parameters'].label = 'Status';
    computedWithDefault['component-parameters'].expression =
      "{f_damage, 'not answered'} == 'not answered' ? 'Missing' : 'Set'";
    computedWithDefault.designerIdentifier = DESIGNER_ID;

    const okStore = buildStoreWithFields({
      f_damage: damage,
      [STORAGE_ID]: computedWithDefault,
    });
    renderEditor(okStore, {});
    expect(screen.queryByTestId('field-error-chip')).toBeNull();
  });

  it('does not show an Error chip for warning-only "Other" vocab issues', () => {
    const soil = getFieldSpec('Select');
    soil['component-parameters'].name = 'f_soil';
    soil['component-parameters'].label = 'Soil';
    soil['component-parameters'].ElementProps = {
      options: [{value: 'Clay', label: 'Clay'}],
      enableOtherOption: true,
    };

    const computed = getFieldSpec('ComputedNumber');
    computed['component-parameters'].name = STORAGE_ID;
    computed['component-parameters'].label = 'Score';
    computed['component-parameters'].expression = "{f_soil} == 'loam' ? 1 : 0";
    computed.designerIdentifier = DESIGNER_ID;

    const store = buildStoreWithFields({f_soil: soil, [STORAGE_ID]: computed});
    renderEditor(store, {});
    expect(screen.queryByTestId('field-error-chip')).toBeNull();
  });

  it('shows an Error chip when a field visibility condition references a missing field or invalid option', () => {
    const choice = getFieldSpec('Select');
    choice['component-parameters'].name = 'f_choice';
    choice['component-parameters'].label = 'Choice';
    choice['component-parameters'].ElementProps = {
      options: [{value: 'Yes', label: 'Yes'}],
      enableOtherOption: false,
    };

    const dependent = getFieldSpec('TextField');
    dependent['component-parameters'].name = STORAGE_ID;
    dependent['component-parameters'].label = 'Details';
    dependent.designerIdentifier = DESIGNER_ID;
    dependent.condition = {
      operator: 'equal',
      field: 'f_choice',
      value: 'RemovedOption',
    };

    const store = buildStoreWithFields({
      f_choice: choice,
      [STORAGE_ID]: dependent,
    });
    const {unmount} = renderEditor(store, {});
    expect(screen.getByTestId('field-error-chip').textContent).toContain(
      'Error'
    );
    unmount();

    const missingTarget = getFieldSpec('TextField');
    missingTarget['component-parameters'].name = STORAGE_ID;
    missingTarget['component-parameters'].label = 'Details';
    missingTarget.designerIdentifier = DESIGNER_ID;
    missingTarget.condition = {
      operator: 'equal',
      field: 'f_deleted',
      value: 'Yes',
    };
    const missingStore = buildStoreWithFields({[STORAGE_ID]: missingTarget});
    renderEditor(missingStore, {});
    expect(screen.getByTestId('field-error-chip').textContent).toContain(
      'Error'
    );
  });

  it('shows an Error chip when RelatedRecordSelector points to a deleted form', () => {
    const rel = getFieldSpec('RelatedRecordSelector');
    rel['component-parameters'].name = STORAGE_ID;
    rel['component-parameters'].label = 'Related Sample';
    rel['component-parameters'].related_type = 'deletedFormId';
    rel.designerIdentifier = DESIGNER_ID;

    const store = buildStoreWithFields({[STORAGE_ID]: rel});
    renderEditor(store, {});
    expect(screen.getByTestId('field-error-chip').textContent).toContain(
      'Error'
    );
  });

  it('shows an Error chip when ParentFieldDisplay references a missing parent field', () => {
    const parentDisplay = getFieldSpec('ParentFieldDisplay');
    parentDisplay['component-parameters'].name = STORAGE_ID;
    parentDisplay['component-parameters'].label = 'Parent Site';
    parentDisplay['component-parameters'].parentFieldId = 'deletedParentField';
    parentDisplay.designerIdentifier = DESIGNER_ID;

    const store = buildStoreWithFields({[STORAGE_ID]: parentDisplay});
    renderEditor(store, {});
    expect(screen.getByTestId('field-error-chip').textContent).toContain(
      'Error'
    );
  });

  it('shows an Error chip when AggregateField references a missing related records field', () => {
    const aggregate = getFieldSpec('AggregateField');
    aggregate['component-parameters'].name = STORAGE_ID;
    aggregate['component-parameters'].label = 'Mean Depth';
    aggregate['component-parameters'].relationFieldId = 'deletedRelation';
    aggregate.designerIdentifier = DESIGNER_ID;

    const store = buildStoreWithFields({[STORAGE_ID]: aggregate});
    renderEditor(store, {});
    expect(screen.getByTestId('field-error-chip').textContent).toContain(
      'Error'
    );
  });

  it('shows no Error chip for a newly added AggregateField', () => {
    const aggregate = getFieldSpec('AggregateField');
    aggregate['component-parameters'].name = STORAGE_ID;
    aggregate.designerIdentifier = DESIGNER_ID;

    const store = buildStoreWithFields({[STORAGE_ID]: aggregate});
    renderEditor(store, {});
    expect(screen.queryByTestId('field-error-chip')).toBeNull();
  });
});
