// SPDX-License-Identifier: Apache-2.0

/**
 * @file Interaction tests for {@link ConditionControl} against a hydrated store.
 */

import {
  isBooleanCondition,
  normaliseConditionForCompare,
} from '@/lib/conditionUtils';
import {migrateNotebook} from '@faims3/data-model';
import {ThemeProvider} from '@mui/material/styles';
import {ToolkitStore} from '@reduxjs/toolkit/dist/configureStore';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import {ReactNode} from 'react';
import {Provider} from 'react-redux';
import {describe, expect, test, vi} from 'vitest';
import {createDesignerStore} from '../createDesignerStore';
import {AppState, NotebookUISpec} from '../state/initial';
import {loaded} from '../store/slices/uiSpec';
import {sampleNotebook} from '../test-notebook';
import globalTheme from '../theme/index';
import {ConditionType} from '../types/condition';
import {ConditionControl} from './condition/ConditionControl';

const WithProviders = ({
  children,
  store,
}: {
  children: ReactNode;
  store: ToolkitStore<AppState>;
}) => (
  <ThemeProvider theme={globalTheme}>
    <Provider store={store}>{children}</Provider>
  </ThemeProvider>
);

describe('ConditionControl', () => {
  test('render and interact with a field condition', () => {
    const store = createDesignerStore();
    const {migrated: notebook} = migrateNotebook(sampleNotebook);
    store.dispatch(loaded(notebook.uiSpec as NotebookUISpec));
    const condition: ConditionType = {
      operator: 'equal',
      field: 'New-Text-Field',
      value: 'test',
    };

    const onChangeFn = vi.fn();
    render(
      <WithProviders store={store}>
        <ConditionControl initial={condition} onChange={onChangeFn} />
      </WithProviders>
    );

    expect(screen.getByTestId('field-input')).toBeDefined();
    expect(screen.getByTestId('operator-input')).toBeDefined();
    expect(screen.getByTestId('value-input')).toBeDefined();

    act(() => {
      const fieldInput = screen
        .getByTestId('field-input')
        .querySelector('input');
      const opInput = screen
        .getByTestId('operator-input')
        .querySelector('input');
      const valueInput = screen
        .getByTestId('value-input')
        .querySelector('input');
      if (fieldInput !== null && valueInput !== null && opInput !== null) {
        fireEvent.change(valueInput, {target: {value: 'Bobalooba'}});
        expect(onChangeFn.mock.lastCall).toStrictEqual([
          {
            field: 'New-Text-Field',
            operator: 'equal',
            value: 'Bobalooba',
          },
        ]);
        fireEvent.change(opInput, {target: {value: 'not-equal'}});
        expect(onChangeFn.mock.lastCall).toStrictEqual([
          {
            field: 'New-Text-Field',
            operator: 'not-equal',
            value: 'Bobalooba',
          },
        ]);
      }
    });
  });

  test('field condition omits field in select', () => {
    const store = createDesignerStore();
    const {migrated: notebook} = migrateNotebook(sampleNotebook);
    store.dispatch(loaded(notebook.uiSpec as NotebookUISpec));

    const theField = 'New-Text-Field';
    const onChangeFn = vi.fn();
    render(
      <WithProviders store={store}>
        <ConditionControl onChange={onChangeFn} field={theField} />
      </WithProviders>
    );
    const select = screen.getByTestId('field-input');
    expect(select).toBeDefined();
    const opInput = screen.getByTestId('operator-input').querySelector('input');
    expect(opInput?.value).toBe('');

    // would like to check for the options but they are not easy to find
    // since they don't render until the option button is clicked
    // this didn't work...
    // fireEvent.mouseDown(select);

    // // select should not have the target field as an option
    // expect(document.querySelector(`[data-value="${theField}"]`)).toBeNull();
    // // but another field is there
    // expect(document.querySelector('[data-value="Sample-Location"]')).not.toBeNull();
  });

  test('MultiSelect option condition picker includes the parent field', () => {
    const store = createDesignerStore();
    const {migrated: notebook} = migrateNotebook(sampleNotebook);
    store.dispatch(loaded(notebook.uiSpec as NotebookUISpec));

    render(
      <WithProviders store={store}>
        <ConditionControl
          onChange={vi.fn()}
          field="New-Text-Field"
          includeField
        />
      </WithProviders>
    );

    const input = within(screen.getByTestId('field-input')).getByRole(
      'combobox'
    ) as HTMLInputElement;
    act(() => {
      input.focus();
      fireEvent.keyDown(input, {key: 'ArrowDown'});
    });
    const optionLabels = screen
      .getAllByRole('option')
      .map(option => option.textContent ?? '');
    expect(
      optionLabels.some(label => label.includes('Location Description'))
    ).toBe(true);
  });

  test('field condition omits all view fields in select', () => {
    const store = createDesignerStore();
    const {migrated: notebook} = migrateNotebook(sampleNotebook);
    store.dispatch(loaded(notebook.uiSpec as NotebookUISpec));

    const theView = 'Primary-New-Section';
    const onChangeFn = vi.fn();
    render(
      <WithProviders store={store}>
        <ConditionControl onChange={onChangeFn} view={theView} />
      </WithProviders>
    );

    const select = screen.getByTestId('field-input');
    expect(select).toBeDefined();
    const opInput = screen.getByTestId('operator-input').querySelector('input');
    expect(opInput?.value).toBe('');

    // would like to check for the options but they are not easy to find
    // since they don't render until the option button is clicked
    // this didn't work...
    // fireEvent.mouseDown(select);
    // // select should not have fields in the target view as an option
    // sampleNotebook.uiSpec.views[theView].fields.map((field) => {
    //   expect(document.querySelector(`[data-value='${field}']`)).toBeNull();
    // });
    // // but another field is there
    // expect(document.querySelector(`[data-value="Field ID"]`)).not.toBeNull();
  });

  /**
   * Builds a store from the sample notebook plus a second form ("Secondary")
   * containing a single field, so cross-form scoping of the field picker can be
   * exercised. Returns the hydrated store.
   */
  const storeWithSecondForm = () => {
    const store = createDesignerStore();
    const {migrated: notebook} = migrateNotebook(
      JSON.parse(JSON.stringify(sampleNotebook))
    );
    const uiSpec = notebook.uiSpec as NotebookUISpec;

    // A field that lives only in the second form.
    uiSpec.fields['Cross-Form-Field'] = {
      ...uiSpec.fields['New-Text-Field'],
      'component-parameters': {
        ...uiSpec.fields['New-Text-Field']['component-parameters'],
        label: 'Cross Form Widget',
        name: 'Cross-Form-Field',
      },
    };
    uiSpec.views['Secondary-Section'] = {
      label: 'Secondary Detail',
      fields: ['Cross-Form-Field'],
    };
    uiSpec.viewsets['Secondary'] = {
      label: 'Secondary Form',
      views: ['Secondary-Section'],
    };
    uiSpec.visible_types.push('Secondary');

    store.dispatch(loaded(uiSpec));
    return store;
  };

  /** Opens the field-picker Autocomplete and returns the rendered option labels. */
  const openFieldOptions = (): string[] => {
    const input = within(screen.getByTestId('field-input')).getByRole(
      'combobox'
    ) as HTMLInputElement;
    act(() => {
      input.focus();
      fireEvent.keyDown(input, {key: 'ArrowDown'});
    });
    return screen
      .getAllByRole('option')
      .map(o => o.textContent ?? '')
      .filter(Boolean);
  };

  test('field condition picker excludes fields from other forms', () => {
    const store = storeWithSecondForm();
    const onChangeFn = vi.fn();
    render(
      <WithProviders store={store}>
        {/* New-Text-Field belongs to the "Primary" form */}
        <ConditionControl onChange={onChangeFn} field={'New-Text-Field'} />
      </WithProviders>
    );

    const optionLabels = openFieldOptions();

    // A same-form field (different section) is still offered.
    expect(optionLabels.some(label => label.includes('ID'))).toBe(true);
    // The field that lives in another form must NOT be offered.
    expect(optionLabels).not.toContain('Cross Form Widget');
  });

  test('section condition picker excludes fields from other forms', () => {
    const store = storeWithSecondForm();
    const onChangeFn = vi.fn();
    render(
      <WithProviders store={store}>
        {/* Primary-New-Section belongs to the "Primary" form */}
        <ConditionControl onChange={onChangeFn} view={'Primary-New-Section'} />
      </WithProviders>
    );

    const optionLabels = openFieldOptions();

    // A field from another section of the same form is still offered.
    expect(optionLabels.some(label => label.includes('ID'))).toBe(true);
    // The field that lives in another form must NOT be offered.
    expect(optionLabels).not.toContain('Cross Form Widget');
  });

  test('wraps a condition and adds another rule to the new group', async () => {
    const store = createDesignerStore();
    const {migrated: notebook} = migrateNotebook(sampleNotebook);
    store.dispatch(loaded(notebook.uiSpec as NotebookUISpec));

    const condition: ConditionType = {
      operator: 'equal',
      field: 'Sample-Location',
      value: 100,
    };

    const onChangeFn = vi.fn();

    render(
      <WithProviders store={store}>
        <ConditionControl initial={condition} onChange={onChangeFn} />
      </WithProviders>
    );

    expect(screen.getAllByTestId('field-input')).toHaveLength(1);

    // Wrapping creates a UI group without automatically adding an empty rule.
    fireEvent.click(screen.getByTestId('split-button'));

    expect(screen.getAllByTestId('field-input')).toHaveLength(1);

    const wrappedGroup = await screen.findByTestId('condition-group-card');

    // Add a new rule explicitly inside the wrapped group.
    fireEvent.click(within(wrappedGroup).getByTestId('add-condition-button'));

    expect(screen.getAllByTestId('field-input')).toHaveLength(2);

    const secondFieldInput = within(
      screen.getAllByTestId('field-input')[1]
    ).getByRole('combobox');

    fireEvent.change(secondFieldInput, {
      target: {value: 'Sample Location'},
    });

    const option = await screen.findByRole('option', {
      name: /sample location/i,
    });

    fireEvent.click(option);

    await waitFor(() => {
      expect(screen.getAllByTestId('value-input')).toHaveLength(2);
    });

    const secondValueInput = screen
      .getAllByTestId('value-input')[1]
      .querySelector('input');

    if (!secondValueInput) {
      throw new Error('Expected the second rule to have a value input');
    }

    // Ignore changes emitted while wrapping and setting up the new rule.
    onChangeFn.mockClear();

    fireEvent.change(secondValueInput, {
      target: {value: '200'},
    });

    await waitFor(() => {
      const updatedCondition = onChangeFn.mock
        .lastCall?.[0] as ConditionType | null;

      if (!updatedCondition || !isBooleanCondition(updatedCondition)) {
        throw new Error(
          'Expected the completed rules to produce a boolean condition'
        );
      }

      expect(updatedCondition.operator).toBe('and');
      expect(updatedCondition.conditions).toHaveLength(2);

      expect(
        normaliseConditionForCompare(updatedCondition.conditions?.[0] ?? null)
      ).toStrictEqual(normaliseConditionForCompare(condition));

      expect(
        normaliseConditionForCompare(updatedCondition.conditions?.[1] ?? null)
      ).toStrictEqual(
        normaliseConditionForCompare({
          operator: 'equal',
          field: 'Sample-Location',
          value: '200',
        })
      );
    });
  });

  test('deletes a rule and keeps the remaining condition', async () => {
    const store = createDesignerStore();
    const {migrated: notebook} = migrateNotebook(sampleNotebook);
    store.dispatch(loaded(notebook.uiSpec as NotebookUISpec));

    const remainingCondition: ConditionType = {
      operator: 'equal',
      field: 'Sample-Location',
      value: 100,
    };

    const deletedCondition: ConditionType = {
      operator: 'equal',
      field: 'Sample-Location',
      value: 200,
    };

    const initialCondition: ConditionType = {
      operator: 'and',
      conditions: [remainingCondition, deletedCondition],
    };

    const onChangeFn = vi.fn();

    render(
      <WithProviders store={store}>
        <ConditionControl initial={initialCondition} onChange={onChangeFn} />
      </WithProviders>
    );

    // Both initial rules are rendered.
    expect(screen.getAllByTestId('field-input')).toHaveLength(2);
    expect(screen.getAllByTestId('delete-button')).toHaveLength(2);

    // Check the initial condition keeps its boolean shape.
    const renderedCondition = onChangeFn.mock
      .lastCall?.[0] as ConditionType | null;

    if (!renderedCondition || !isBooleanCondition(renderedCondition)) {
      throw new Error(
        'Expected the initial condition to be a boolean condition'
      );
    }

    expect(renderedCondition.conditions).toHaveLength(2);
    expect(renderedCondition.conditions?.[0]).toStrictEqual(remainingCondition);
    expect(renderedCondition.conditions?.[1]).toStrictEqual(deletedCondition);

    // Ignore the change emitted from the initial render.
    onChangeFn.mockClear();

    // Delete the second rule.
    fireEvent.click(screen.getAllByTestId('delete-button')[1]);

    // Only the first rule remains in the editor.
    expect(screen.getAllByTestId('field-input')).toHaveLength(1);

    await waitFor(() => {
      const updatedCondition = onChangeFn.mock
        .lastCall?.[0] as ConditionType | null;
      if (!updatedCondition) {
        throw new Error('Expected the remaining condition to exist');
      }

      // The one-rule group is normalised to the remaining rule.
      expect(isBooleanCondition(updatedCondition)).toBe(false);
      // Normalises conditions to the same key order before comparison.
      expect(normaliseConditionForCompare(updatedCondition)).toStrictEqual(
        normaliseConditionForCompare(remainingCondition)
      );
    });
  });

  test('ungroups a condition group and keeps its rules', async () => {
    const store = createDesignerStore();
    const {migrated: notebook} = migrateNotebook(sampleNotebook);
    store.dispatch(loaded(notebook.uiSpec as NotebookUISpec));

    const firstGroupedCondition: ConditionType = {
      operator: 'equal',
      field: 'Sample-Location',
      value: 100,
    };

    const secondGroupedCondition: ConditionType = {
      operator: 'equal',
      field: 'Sample-Location',
      value: 200,
    };

    const remainingCondition: ConditionType = {
      operator: 'equal',
      field: 'Sample-Location',
      value: 300,
    };

    const initialCondition: ConditionType = {
      operator: 'or',
      conditions: [
        {
          operator: 'and',
          conditions: [firstGroupedCondition, secondGroupedCondition],
        },
        remainingCondition,
      ],
    };

    const onChangeFn = vi.fn();

    render(
      <WithProviders store={store}>
        <ConditionControl initial={initialCondition} onChange={onChangeFn} />
      </WithProviders>
    );

    // Two rules are inside the nested group and one remains at the root.
    expect(screen.getAllByTestId('field-input')).toHaveLength(3);

    const nestedGroup = screen.getByTestId('condition-group-card');

    // Ignore the change emitted during the initial render.
    onChangeFn.mockClear();

    fireEvent.click(
      within(nestedGroup).getByTestId('condition-ungroup-button')
    );

    // Ungrouping removes only the nested group structure.
    await waitFor(() => {
      expect(screen.queryByTestId('condition-group-card')).toBeNull();
    });

    expect(screen.getAllByTestId('field-input')).toHaveLength(3);

    await waitFor(() => {
      const updatedCondition = onChangeFn.mock
        .lastCall?.[0] as ConditionType | null;

      if (!updatedCondition || !isBooleanCondition(updatedCondition)) {
        throw new Error(
          'Expected the ungrouped rules to remain a boolean condition'
        );
      }

      expect(updatedCondition.operator).toBe('or');
      expect(updatedCondition.conditions).toHaveLength(3);

      expect(normaliseConditionForCompare(updatedCondition)).toStrictEqual(
        normaliseConditionForCompare({
          operator: 'or',
          conditions: [
            firstGroupedCondition,
            secondGroupedCondition,
            remainingCondition,
          ],
        })
      );
    });
  });

  test('deletes a condition group and all rules inside it', async () => {
    const store = createDesignerStore();
    const {migrated: notebook} = migrateNotebook(sampleNotebook);
    store.dispatch(loaded(notebook.uiSpec as NotebookUISpec));

    const firstGroupedCondition: ConditionType = {
      operator: 'equal',
      field: 'Sample-Location',
      value: 100,
    };

    const secondGroupedCondition: ConditionType = {
      operator: 'equal',
      field: 'Sample-Location',
      value: 200,
    };

    const remainingCondition: ConditionType = {
      operator: 'equal',
      field: 'Sample-Location',
      value: 300,
    };

    const initialCondition: ConditionType = {
      operator: 'or',
      conditions: [
        {
          operator: 'and',
          conditions: [firstGroupedCondition, secondGroupedCondition],
        },
        remainingCondition,
      ],
    };

    const onChangeFn = vi.fn();

    render(
      <WithProviders store={store}>
        <ConditionControl initial={initialCondition} onChange={onChangeFn} />
      </WithProviders>
    );

    expect(screen.getAllByTestId('field-input')).toHaveLength(3);

    const nestedGroup = screen.getByTestId('condition-group-card');

    // Ignore the change emitted during the initial render.
    onChangeFn.mockClear();

    fireEvent.click(
      within(nestedGroup).getByTestId('condition-delete-group-button')
    );

    // Deleting the group also deletes every rule inside it.
    await waitFor(() => {
      expect(screen.queryByTestId('condition-group-card')).toBeNull();
    });

    expect(screen.getAllByTestId('field-input')).toHaveLength(1);

    await waitFor(() => {
      const updatedCondition = onChangeFn.mock
        .lastCall?.[0] as ConditionType | null;

      if (!updatedCondition) {
        throw new Error('Expected the remaining condition to exist');
      }

      // A root containing one rule is saved as the rule itself.
      expect(isBooleanCondition(updatedCondition)).toBe(false);

      expect(normaliseConditionForCompare(updatedCondition)).toStrictEqual(
        normaliseConditionForCompare(remainingCondition)
      );
    });
  });

  test('single-select offers is-one-of and coerces the value to an array', async () => {
    const store = createDesignerStore();
    const {migrated: notebook} = migrateNotebook(sampleNotebook);
    store.dispatch(loaded(notebook.uiSpec as NotebookUISpec));

    const condition: ConditionType = {
      operator: 'equal',
      field: 'Type',
      value: 'Igneous',
    };

    const onChangeFn = vi.fn();
    render(
      <WithProviders store={store}>
        <ConditionControl initial={condition} onChange={onChangeFn} />
      </WithProviders>
    );

    const operatorControl = screen.getByTestId('operator-input');
    fireEvent.mouseDown(within(operatorControl).getByRole('combobox'));

    expect(screen.getByRole('option', {name: /is one of/i})).toBeDefined();
    expect(screen.getByRole('option', {name: /is not one of/i})).toBeDefined();

    fireEvent.click(screen.getByRole('option', {name: /is one of/i}));

    await waitFor(() => {
      expect(onChangeFn.mock.lastCall).toStrictEqual([
        {
          field: 'Type',
          operator: 'is-one-of',
          value: ['Igneous'],
        },
      ]);
    });

    fireEvent.mouseDown(
      within(screen.getByTestId('value-input')).getByRole('combobox')
    );
    expect(screen.getAllByRole('checkbox').length).toBeGreaterThan(1);
  });

  test('single-select coerces is-one-of values back to a scalar for equal', async () => {
    const store = createDesignerStore();
    const {migrated: notebook} = migrateNotebook(sampleNotebook);
    store.dispatch(loaded(notebook.uiSpec as NotebookUISpec));

    const condition: ConditionType = {
      operator: 'is-one-of',
      field: 'Type',
      value: ['Igneous', 'Metamorphic'],
    };

    const onChangeFn = vi.fn();
    render(
      <WithProviders store={store}>
        <ConditionControl initial={condition} onChange={onChangeFn} />
      </WithProviders>
    );

    fireEvent.mouseDown(
      within(screen.getByTestId('operator-input')).getByRole('combobox')
    );
    fireEvent.click(
      screen.getByRole('option', {
        name: (label: string) => label.startsWith('Equal to'),
      })
    );

    await waitFor(() => {
      expect(onChangeFn.mock.lastCall).toStrictEqual([
        {
          field: 'Type',
          operator: 'equal',
          value: 'Igneous',
        },
      ]);
    });
  });

  test.each([
    'NumberField',
    'PercentageSlider',
    'TakeBearing',
    'ComputedNumber',
  ])('%s condition values are stored as numbers', componentName => {
    const store = createDesignerStore();
    const {migrated: notebook} = migrateNotebook(sampleNotebook);
    const uiSpec = structuredClone(notebook.uiSpec) as NotebookUISpec;
    uiSpec.fields['Numeric'] = {
      'component-namespace': 'faims-custom',
      'component-name': componentName,
      'type-returned': 'faims-core::Number',
      'component-parameters': {name: 'Numeric', label: 'Numeric'},
      initialValue: null,
    } as NotebookUISpec['fields'][string];
    Object.values(uiSpec.views)[0].fields.push('Numeric');
    store.dispatch(loaded(uiSpec));

    const onChangeFn = vi.fn();
    render(
      <WithProviders store={store}>
        <ConditionControl
          // a string value, as saved by older Designer versions
          initial={{operator: 'equal', field: 'Numeric', value: '90'}}
          onChange={onChangeFn}
        />
      </WithProviders>
    );

    const input = screen
      .getByTestId('value-input')
      .querySelector('input') as HTMLInputElement;
    expect(input.value).toBe('90');

    fireEvent.change(input, {target: {value: '45.5'}});
    expect(onChangeFn.mock.lastCall?.[0].value).toBe(45.5);

    // Clearing must not turn into 0.
    fireEvent.change(input, {target: {value: ''}});
    expect(onChangeFn.mock.lastCall?.[0].value).toBe('');
  });

  test('TakeBearing field exposes numeric condition operators', () => {
    const store = createDesignerStore();
    const {migrated: notebook} = migrateNotebook(sampleNotebook);
    const uiSpec = structuredClone(notebook.uiSpec) as NotebookUISpec;
    uiSpec.fields['Bearing'] = {
      'component-namespace': 'faims-custom',
      'component-name': 'TakeBearing',
      'type-returned': 'faims-core::JSON',
      exportName: 'Bearing',
      'component-parameters': {
        name: 'Bearing',
        label: 'Bearing',
        precision: 0,
      },
      initialValue: null,
    } as NotebookUISpec['fields'][string];
    const firstView = Object.values(uiSpec.views)[0];
    firstView.fields.push('Bearing');
    store.dispatch(loaded(uiSpec));

    const condition: ConditionType = {
      operator: 'greater',
      field: 'Bearing',
      value: 90,
    };

    const onChangeFn = vi.fn();
    render(
      <WithProviders store={store}>
        <ConditionControl initial={condition} onChange={onChangeFn} />
      </WithProviders>
    );

    const operatorControl = screen.getByTestId('operator-input');
    fireEvent.mouseDown(within(operatorControl).getByRole('combobox'));

    expect(
      screen.getByRole('option', {name: /^greater than\b/i})
    ).toBeDefined();
    expect(screen.getByRole('option', {name: /^less than\b/i})).toBeDefined();
  });
});
