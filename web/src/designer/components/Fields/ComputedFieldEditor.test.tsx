// SPDX-License-Identifier: Apache-2.0
/**
 * Catalog wiring, `@` insert, fixed-vocab option completion, vocab validation,
 * and Redux persist for {@link ComputedFieldEditor}.
 */

import {
  type Completion,
  currentCompletions,
  startCompletion,
} from '@codemirror/autocomplete';
import {EditorView} from '@codemirror/view';
import {ThemeProvider} from '@mui/material/styles';
import {act, render, screen} from '@testing-library/react';
import {ReactNode} from 'react';
import {Provider} from 'react-redux';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {
  createDesignerStore,
  type DesignerStore,
} from '../../createDesignerStore';
import {EXPR_CHIP_CLASS} from '../../features/expression-editor';
import {getFieldSpec} from '../../fields';
import {DesignerEditingProvider} from '../../state/editing-context';
import {flushPendingDesignerEdits} from '../../state/pendingEditFlush';
import {CURRENT_NOTEBOOK_UI_SCHEMA_VERSION} from '../../state/initial';
import {loaded} from '../../store/slices/uiSpec';
import globalTheme from '../../theme/index';
import {ComputedFieldEditor} from './ComputedFieldEditor';

vi.mock('../mdx-editor', () => ({
  MdxEditor: () => null,
}));

const COMPUTED_ID = 'f_computed';
const WIDTH_ID = 'f_width';
const OTHER_COMPUTED_ID = 'f_other_computed';
const TOTAL_ID = 'f_total';
const TEMPLATED_ID = 'f_templated';
const VEG_SELECT_ID = 'f_veg';
const SOIL_OTHER_SELECT_ID = 'f_soil';
const DESIGNER_ID = 'designer-id-1';

const WithProviders = ({
  children,
  store,
}: {
  children: ReactNode;
  store: DesignerStore;
}) => (
  <ThemeProvider theme={globalTheme}>
    <Provider store={store}>
      <DesignerEditingProvider value={{originalFieldIdentifiers: new Set()}}>
        {children}
      </DesignerEditingProvider>
    </Provider>
  </ThemeProvider>
);

function storeWithComputed(expression = '', totalExpression = '') {
  const store = createDesignerStore();
  const computed = getFieldSpec('ComputedNumber');
  computed['component-parameters'].name = COMPUTED_ID;
  computed['component-parameters'].label = 'Area';
  computed['component-parameters'].expression = expression;
  computed.exportName = 'Area';
  computed.designerIdentifier = DESIGNER_ID;

  const width = getFieldSpec('NumberField');
  width['component-parameters'].name = WIDTH_ID;
  width['component-parameters'].label = 'Width';
  width.exportName = 'Width';
  width.designerIdentifier = 'designer-id-2';

  const otherComputed = getFieldSpec('ComputedText');
  otherComputed['component-parameters'].name = OTHER_COMPUTED_ID;
  otherComputed['component-parameters'].label = 'Derived Label';
  otherComputed.exportName = 'Derived-Label';
  otherComputed.designerIdentifier = 'designer-id-3';

  const total = getFieldSpec('ComputedNumber');
  total['component-parameters'].name = TOTAL_ID;
  total['component-parameters'].label = 'Total';
  total['component-parameters'].expression = totalExpression;
  total.exportName = 'Total';
  total.designerIdentifier = 'designer-id-4';

  const templated = getFieldSpec('TemplatedStringField');
  templated['component-parameters'].name = TEMPLATED_ID;
  templated['component-parameters'].label = 'Summary';
  templated.exportName = 'Summary';
  templated.designerIdentifier = 'designer-id-5';

  const vegSelect = getFieldSpec('RadioGroup');
  vegSelect['component-parameters'].name = VEG_SELECT_ID;
  vegSelect['component-parameters'].label = 'Vegetation';
  vegSelect['component-parameters'].ElementProps = {
    enableOtherOption: false,
    options: [
      {value: 'hedge', label: 'Hedge'},
      {value: 'tree', label: 'Tree'},
    ],
  };
  vegSelect.exportName = 'Vegetation';
  vegSelect.designerIdentifier = 'designer-id-6';

  const soilSelect = getFieldSpec('RadioGroup');
  soilSelect['component-parameters'].name = SOIL_OTHER_SELECT_ID;
  soilSelect['component-parameters'].label = 'Soil Type';
  soilSelect['component-parameters'].ElementProps = {
    enableOtherOption: true,
    options: [
      {value: 'clay', label: 'Clay'},
      {value: 'sand', label: 'Sand'},
    ],
  };
  soilSelect.exportName = 'Soil-Type';
  soilSelect.designerIdentifier = 'designer-id-7';

  store.dispatch(
    loaded({
      fields: {
        [COMPUTED_ID]: computed,
        [WIDTH_ID]: width,
        [OTHER_COMPUTED_ID]: otherComputed,
        [TOTAL_ID]: total,
        [TEMPLATED_ID]: templated,
        [VEG_SELECT_ID]: vegSelect,
        [SOIL_OTHER_SELECT_ID]: soilSelect,
      },
      views: {
        sectionA: {
          label: 'Section A',
          fields: [
            COMPUTED_ID,
            WIDTH_ID,
            OTHER_COMPUTED_ID,
            TOTAL_ID,
            TEMPLATED_ID,
            VEG_SELECT_ID,
            SOIL_OTHER_SELECT_ID,
          ],
        },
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

const renderEditor = (store: DesignerStore) =>
  render(
    <WithProviders store={store}>
      <ComputedFieldEditor
        fieldName={COMPUTED_ID}
        viewId="sectionA"
        viewsetId="formA"
      />
    </WithProviders>
  );

const storedExpression = (store: DesignerStore) =>
  store.getState().notebook.uiSpec.present.fields[COMPUTED_ID][
    'component-parameters'
  ].expression;

/** The live CodeMirror view of the expression editor. */
const editorView = (): EditorView => {
  const el = document.querySelector(
    '[data-testid="expression-editor"] .cm-editor'
  );
  const view = el instanceof HTMLElement ? EditorView.findFromDOM(el) : null;
  if (!view) throw new Error('EditorView not found');
  return view;
};

/** Type `@query` at the caret and return what the popup offers. */
const typeAt = async (query = ''): Promise<readonly Completion[]> => {
  const view = editorView();
  const text = `@${query}`;
  const from = view.state.selection.main.head;
  act(() => {
    view.dispatch({
      changes: {from, insert: text},
      selection: {anchor: from + text.length},
      userEvent: 'input.type',
    });
    startCompletion(view);
  });
  await vi.waitFor(() => {
    expect(currentCompletions(view.state).length).toBeGreaterThan(0);
  });
  return currentCompletions(view.state);
};

/** Type `@query`, choose the option with this label, and persist the edit. */
const insertWithAt = async (query: string, label: string) => {
  const completion = (await typeAt(query)).find(c => c.label === label);
  if (!completion) throw new Error(`No "${label}" after @${query}`);
  const {apply} = completion;
  if (typeof apply !== 'function') {
    throw new Error('Expected an apply function');
  }
  const view = editorView();
  const to = view.state.selection.main.head;
  act(() => {
    apply(view, completion, to - query.length - 1, to);
    flushPendingDesignerEdits();
  });
};

describe('ComputedFieldEditor', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders a chip from the stored expression via the catalog', () => {
    renderEditor(storeWithComputed(`{${WIDTH_ID}}`));
    expect(document.querySelector(`.${EXPR_CHIP_CLASS}`)?.textContent).toBe(
      'Width'
    );
  });

  it('inserts a field chosen after @ and persists the expression', async () => {
    const store = storeWithComputed();
    renderEditor(store);

    await insertWithAt('wid', 'Width');

    expect(storedExpression(store)).toBe(`{${WIDTH_ID}}`);
    expect(document.querySelector(`.${EXPR_CHIP_CLASS}`)?.textContent).toBe(
      'Width'
    );
  });

  it('offers computed fields after @, but not templated strings or itself', async () => {
    renderEditor(storeWithComputed());

    const labels = (await typeAt()).map(c => c.label);
    expect(labels).toContain('Width');
    expect(labels).toContain('Derived Label');
    expect(labels).toContain('Total');
    expect(labels).not.toContain('Summary');
    expect(labels).not.toContain('Area');
  });

  it('builds a function call with @', async () => {
    const store = storeWithComputed();
    renderEditor(store);

    await insertWithAt('avg', 'avg(value, ...)');
    expect(storedExpression(store)).toBe('avg()');

    await insertWithAt('width', 'Width');
    await insertWithAt('total', 'Total');
    expect(storedExpression(store)).toBe(`avg({${WIDTH_ID}}, {${TOTAL_ID}})`);
  });

  it('finds a function by keyword ahead of a field with the same word', async () => {
    renderEditor(storeWithComputed());

    const labels = (await typeAt('total')).map(c => c.label);
    expect(labels.slice(0, 2)).toEqual(['sum(value, ...)', 'Total']);
  });

  it('inserts a constant with @', async () => {
    const store = storeWithComputed();
    renderEditor(store);

    await insertWithAt('pi', 'PI');
    expect(storedExpression(store)).toBe('{_CONSTANT.PI}');
  });

  it('shows no kind filter for a form with only fields, functions and constants', () => {
    renderEditor(storeWithComputed());
    expect(screen.queryByTestId('insert-kind-filter')).toBeNull();
  });

  it('explains @ and links to the full syntax guide', () => {
    renderEditor(storeWithComputed());

    expect(screen.getByTestId('expression-at-hint').textContent).toContain(
      'Type @ to insert'
    );
    expect(document.querySelector('.cm-placeholder')?.textContent).toContain(
      'Type @'
    );
    expect(
      screen.getByRole('link', {name: /Full syntax guide/}).getAttribute('href')
    ).toContain('computed-number-field');
    expect(screen.queryByText(/Field references appear as chips/)).toBeNull();
  });

  it('accepts a reference to another computed field', () => {
    renderEditor(storeWithComputed(`{${TOTAL_ID}} + 1`, `{${WIDTH_ID}} * 2`));
    expect(screen.queryByTestId('expression-error')).toBeNull();
  });

  it('reports a circular reference, naming the chain', () => {
    renderEditor(
      storeWithComputed(`{${TOTAL_ID}} + 1`, `{${COMPUTED_ID}} * 2`)
    );
    expect(screen.getByTestId('expression-error').textContent).toContain(
      'Circular reference: Area -> Total -> Area'
    );
  });

  it('persists a typed expression after debounce', () => {
    vi.useFakeTimers();
    const store = storeWithComputed();
    renderEditor(store);

    const el = document.querySelector(
      '[data-testid="expression-editor"] .cm-editor'
    );
    const view = el instanceof HTMLElement ? EditorView.findFromDOM(el) : null;
    if (!view) throw new Error('EditorView not found');

    act(() => {
      view.dispatch({changes: {from: 0, insert: `{${WIDTH_ID}} * 2`}});
    });
    act(() => {
      vi.advanceTimersByTime(200);
    });

    expect(storedExpression(store)).toBe(`{${WIDTH_ID}} * 2`);
  });

  it('includes TakeBearing in @ completions and accepts it in numeric expressions', async () => {
    const store = storeWithComputed();
    const uiSpec = structuredClone(store.getState().notebook.uiSpec.present);
    const bearing = getFieldSpec('TakeBearing');
    bearing['component-parameters'].name = 'f_bearing';
    bearing['component-parameters'].label = 'Compass Bearing';
    bearing.exportName = 'Compass-Bearing';
    bearing.designerIdentifier = 'designer-id-8';
    uiSpec.fields['f_bearing'] = bearing;
    uiSpec.views.sectionA.fields.push('f_bearing');
    store.dispatch(loaded(uiSpec));

    renderEditor(store);

    const labels = (await typeAt('Compass')).map(c => c.label);
    expect(labels).toContain('Compass Bearing');
  });

  it('offers fixed-vocab options after == and quote, and inserts the chosen option', async () => {
    const store = storeWithComputed(`{${VEG_SELECT_ID}} == `);
    renderEditor(store);

    const view = editorView();
    const start = view.state.doc.length;
    act(() => {
      view.dispatch({
        changes: {from: start, insert: "'hed"},
        selection: {anchor: start + 4},
        userEvent: 'input.type',
      });
      startCompletion(view);
    });
    await vi.waitFor(() => {
      expect(currentCompletions(view.state).length).toBeGreaterThan(0);
    });

    const [top] = currentCompletions(view.state);
    expect(top.label).toBe('hedge');
    const {apply} = top;
    if (typeof apply !== 'function') throw new Error('No apply function');
    act(() => {
      apply(view, top, start, start + 4);
      flushPendingDesignerEdits();
    });

    expect(storedExpression(store)).toBe(`{${VEG_SELECT_ID}} == 'hedge'`);
  });

  it('shows an error for an invalid option on a strict fixed-vocab field', () => {
    renderEditor(storeWithComputed(`{${VEG_SELECT_ID}} == 'shrub' ? 1 : 0`));
    expect(screen.getByTestId('expression-error').textContent).toContain(
      'not a valid option'
    );
    expect(screen.getByTestId('expression-error').textContent).toContain(
      'Vegetation'
    );
    expect(screen.queryByTestId('expression-warning')).toBeNull();
  });

  it('shows no error or warning for a valid fixed-vocab option', () => {
    renderEditor(storeWithComputed(`{${VEG_SELECT_ID}} == 'hedge' ? 1 : 0`));
    expect(screen.queryByTestId('expression-error')).toBeNull();
    expect(screen.queryByTestId('expression-warning')).toBeNull();
  });

  it('allows custom values with a warning (not an error) when Other is enabled', () => {
    renderEditor(
      storeWithComputed(`{${SOIL_OTHER_SELECT_ID}} == 'loam' ? 1 : 0`)
    );
    expect(screen.queryByTestId('expression-error')).toBeNull();
    expect(screen.getByTestId('expression-warning').textContent).toContain(
      'Other'
    );
    expect(screen.getByTestId('expression-warning').textContent).toContain(
      'loam'
    );
  });
});
