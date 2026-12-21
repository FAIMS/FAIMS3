// SPDX-License-Identifier: Apache-2.0
/**
 * @file Tests for fixed-vocabulary option completion when comparing a choice
 * field with `==` or `!=`.
 */
import {
  CompletionContext,
  currentCompletions,
  startCompletion,
} from '@codemirror/autocomplete';
import {EditorState} from '@codemirror/state';
import {EditorView} from '@codemirror/view';
import {afterEach, describe, expect, it, vi} from 'vitest';
import type {FieldType} from '../../state/initial';
import {atCompletionExtension, insertOptionsOf} from './atCompletion';
import {createChipCatalog} from './chipModel';
import type {InsertOption} from './insertOptions';
import {
  applyOptionValue,
  escapeOptionLiteral,
  findReplaceEnd,
  matchOptionComparison,
  optionCompletionSource,
  searchVocabOptions,
} from './optionCompletion';
import {catalogOf} from './refChipExtension';

const choiceField = (
  id: string,
  label: string,
  componentName: 'RadioGroup' | 'Select' | 'MultiSelect',
  options: Array<{value: string; label?: string}>,
  enableOtherOption = false
): FieldType => ({
  'component-namespace': 'faims-custom',
  'component-name': componentName,
  'type-returned':
    componentName === 'MultiSelect'
      ? 'faims-core::Array'
      : 'faims-core::String',
  exportName: label,
  'component-parameters': {
    name: id,
    label,
    helperText: '',
    advancedHelperText: '',
    required: false,
    ElementProps: {
      options: options.map(o => ({
        value: o.value,
        label: o.label ?? o.value,
      })),
      enableOtherOption,
    },
  },
  initialValue: componentName === 'MultiSelect' ? [] : '',
});

const relatedRecordField = (id: string, label: string): FieldType => ({
  'component-namespace': 'faims-custom',
  'component-name': 'RelatedRecordSelector',
  'type-returned': 'faims-core::Relationship',
  exportName: label,
  'component-parameters': {
    name: id,
    label,
    helperText: '',
    advancedHelperText: '',
    required: false,
  },
  initialValue: null,
});

const textField = (id: string, label: string): FieldType => ({
  'component-namespace': 'faims-custom',
  'component-name': 'TextField',
  'type-returned': 'faims-core::String',
  exportName: label,
  'component-parameters': {
    name: id,
    label,
    helperText: '',
    advancedHelperText: '',
    required: false,
  },
  initialValue: '',
});

const catalog = createChipCatalog({
  fields: {
    f_veg: choiceField(
      'f_veg',
      'Vegetation',
      'RadioGroup',
      [
        {value: 'low_shrub', label: 'Low Shrub'},
        {value: 'hedge', label: 'Hedge'},
        {value: 'tree', label: 'Tall Tree'},
        {value: "don't know", label: "Don't know"},
      ],
      false
    ),
    f_soil: choiceField(
      'f_soil',
      'Soil Type',
      'Select',
      [
        {value: 'clay', label: 'Clay'},
        {value: 'sand', label: 'Sand'},
        {value: 'silt', label: 'Silt'},
      ],
      true
    ),
    f_multi: choiceField(
      'f_multi',
      'Features',
      'MultiSelect',
      [
        {value: 'rock', label: 'Rock'},
        {value: 'water', label: 'Water'},
      ],
      false
    ),
    f_empty: choiceField('f_empty', 'Empty', 'RadioGroup', [], false),
    f_notes: textField('f_notes', 'Notes'),
    f_link: relatedRecordField('f_link', 'Linked plot'),
    f_linked_veg: choiceField(
      'f_linked_veg',
      'Linked vegetation',
      'RadioGroup',
      [
        {value: 'canopy', label: 'Canopy'},
        {value: 'understorey', label: 'Understorey'},
      ],
      false
    ),
  },
  views: {
    sectionA: {
      label: 'Section A',
      fields: ['f_veg', 'f_soil', 'f_multi', 'f_empty', 'f_notes', 'f_link'],
    },
  },
  viewsets: {formA: {label: 'Form A', views: ['sectionA']}},
  customMetadataKeys: [],
});

const views: EditorView[] = [];

const editorWith = (doc: string, pos = doc.length): EditorView => {
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc,
      selection: {anchor: pos},
      extensions: [catalogOf(catalog), atCompletionExtension],
    }),
  });
  views.push(view);
  return view;
};

const offered = (doc: string, pos = doc.length) => {
  const view = editorWith(doc, pos);
  return optionCompletionSource(new CompletionContext(view.state, pos, false));
};

afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
});

describe('matchOptionComparison', () => {
  it('detects {ref} == and != with single or double quotes', () => {
    expect(matchOptionComparison("{f_veg} == '", 12)).toEqual({
      ref: 'f_veg',
      quote: "'",
      quoteStart: 11,
      query: '',
    });
    expect(matchOptionComparison("{f_veg} != 'hed", 15)).toEqual({
      ref: 'f_veg',
      quote: "'",
      quoteStart: 11,
      query: 'hed',
    });
    expect(matchOptionComparison('{f_veg} == "tr', 14)).toEqual({
      ref: 'f_veg',
      quote: '"',
      quoteStart: 11,
      query: 'tr',
    });
  });

  it('handles defaults, parentheses, parent refs, and compound expressions', () => {
    expect(matchOptionComparison("{f_veg, 'hedge'} == 'tr", 23)).toMatchObject({
      ref: 'f_veg',
      query: 'tr',
    });
    expect(matchOptionComparison("({f_veg}) == 'tr", 16)).toMatchObject({
      ref: 'f_veg',
      query: 'tr',
    });
    expect(matchOptionComparison("{_PARENT.f_veg} != 'he", 22)).toMatchObject({
      ref: '_PARENT.f_veg',
      query: 'he',
    });
    expect(
      matchOptionComparison("{f_veg} == 'hedge' || {f_soil} == 'cl", 37)
    ).toMatchObject({ref: 'f_soil', query: 'cl', quoteStart: 34});
  });

  it('unescapes escaped quotes inside the query', () => {
    expect(matchOptionComparison("{f_veg} == 'don\\'t", 18)).toMatchObject({
      ref: 'f_veg',
      query: "don't",
    });
  });

  it('returns null outside a comparison string or after closing quote', () => {
    expect(matchOptionComparison("{f_veg} == 'hedge'", 18)).toBeNull();
    expect(matchOptionComparison("{f_veg} == 'hedge' ? 'Lo", 24)).toBeNull();
    expect(matchOptionComparison("{f_veg} == 'hedge' && '", 23)).toBeNull();
    expect(matchOptionComparison("{f_veg, 'hed", 12)).toBeNull();
    expect(matchOptionComparison("{f_veg} == 'a == ' || 'x", 24)).toBeNull();
  });

  it('detects reversed comparisons when editing inside an existing quoted literal', () => {
    expect(matchOptionComparison("'hed' == {f_veg}", 4)).toEqual({
      ref: 'f_veg',
      quote: "'",
      quoteStart: 0,
      query: 'hed',
    });
  });
});

describe('escapeOptionLiteral & findReplaceEnd', () => {
  it('escapes quotes and backslashes for the active quote style', () => {
    expect(escapeOptionLiteral("don't know", "'")).toBe("'don\\'t know'");
    expect(escapeOptionLiteral("don't know", '"')).toBe('"don\'t know"');
    expect(escapeOptionLiteral('a\\b', "'")).toBe("'a\\\\b'");
  });

  it('replaces through an existing closing quote without eating later strings', () => {
    expect(findReplaceEnd("{f_veg} == 'hed'", 15, "'")).toBe(16);
    expect(findReplaceEnd("{f_veg} == 'h' || {f_veg} == 'tree'", 13, "'")).toBe(
      14
    );
    expect(
      findReplaceEnd("{f_veg} == 'hed || {f_veg} == 'tree'", 15, "'")
    ).toBe(15);
  });
});

describe('searchVocabOptions', () => {
  const opts = [
    {value: 'low_shrub', label: 'Low Shrub'},
    {value: 'hedge', label: 'Hedge'},
    {value: 'tree', label: 'Tall Tree'},
  ];

  it('preserves field-defined order when browsing with empty query', () => {
    expect(searchVocabOptions(opts, '').map(r => r.option.value)).toEqual([
      'low_shrub',
      'hedge',
      'tree',
    ]);
  });

  it('fuzzy searches across both value and display label', () => {
    expect(searchVocabOptions(opts, 'tall').map(r => r.option.value)).toEqual([
      'tree',
    ]);
    expect(searchVocabOptions(opts, 'hdg').map(r => r.option.value)).toEqual([
      'hedge',
    ]);
    expect(searchVocabOptions(opts, 'low').map(r => r.option.value)).toEqual([
      'low_shrub',
    ]);
  });
});

describe('optionCompletionSource', () => {
  it('returns null for non-vocabulary fields and empty strict vocab fields', () => {
    expect(offered("{f_notes} == '")).toBeNull();
    expect(offered("{f_empty} == '")).toBeNull();
    expect(offered("{f_unknown} == '")).toBeNull();
  });

  it('lists all predefined options in order when typing opening quote on a strict select', () => {
    const result = offered("{f_veg} == '");
    expect(result?.from).toBe(11);
    expect(result?.filter).toBe(false);
    expect(result?.options.map(o => o.label)).toEqual([
      'low_shrub',
      'hedge',
      'tree',
      "don't know",
    ]);
    expect(result?.options[0].detail).toBe('Low Shrub');
    const section = result?.options[0].section;
    expect(typeof section === 'object' ? section.name : '').toContain(
      'select one'
    );
  });

  it('supports MultiSelect and parent field vocabularies', () => {
    expect(offered("{f_multi} == '")?.options.map(o => o.label)).toEqual([
      'rock',
      'water',
    ]);
    expect(
      offered("{_PARENT.f_veg} == 'tr")?.options.map(o => o.label)
    ).toEqual(['tree']);
  });

  it('offers linked-record selector vocabularies', () => {
    expect(
      offered("{f_link.f_linked_veg} == '")?.options.map(o => o.label)
    ).toEqual(['canopy', 'understorey']);
    expect(
      offered("{f_link.f_linked_veg} == 'can")?.options.map(o => o.label)
    ).toEqual(['canopy']);
  });

  it('encourages selecting a valid option when query has no match on a strict select', () => {
    const result = offered("{f_veg} == 'zzznomatch");
    expect(result?.options.map(o => o.label)).toEqual([
      'low_shrub',
      'hedge',
      'tree',
      "don't know",
    ]);
    const section = result?.options[0].section;
    expect(typeof section === 'object' ? section.name : '').toContain(
      'No match for "zzznomatch"'
    );
  });

  it('allows custom manual values when Other is enabled', () => {
    const browse = offered("{f_soil} == '");
    expect(browse?.options.map(o => o.label)).toEqual(['clay', 'sand', 'silt']);
    const browseSection = browse?.options[0].section;
    expect(
      typeof browseSection === 'object' ? browseSection.name : ''
    ).toContain('custom value');

    // Partial match offers predefined match + custom "Other" value
    const partial = offered("{f_soil} == 'sa");
    expect(partial?.options.some(o => o.label === 'sand')).toBe(true);
    const customPartial = partial?.options.find(
      o => o.detail === 'Custom "Other" value'
    );
    expect(customPartial?.label).toBe('Other: sa');
    expect(customPartial?.displayLabel).toBe('Use "Other: sa"');

    // Completely custom value offers custom "Other" value
    const customOnly = offered("{f_soil} == 'loam");
    expect(customOnly?.options).toHaveLength(1);
    expect(customOnly?.options[0].label).toBe('Other: loam');
    expect(customOnly?.options[0].detail).toBe('Custom "Other" value');

    // An already-prefixed value is not prefixed twice
    const prefixed = offered("{f_soil} == 'Other: loam");
    expect(prefixed?.options.map(o => o.label)).toEqual(['Other: loam']);

    // Exact match to predefined option does not duplicate a custom entry
    const exact = offered("{f_soil} == 'clay");
    expect(exact?.options.some(o => o.detail === 'Custom "Other" value')).toBe(
      false
    );
  });
});

describe('applyOptionValue & live popup', () => {
  it('inserts an escaped quoted literal and moves the caret past the closing quote', () => {
    const view = editorWith("{f_veg} == 'don");
    applyOptionValue(view, "don't know", "'", 11, 15);
    expect(view.state.doc.toString()).toBe("{f_veg} == 'don\\'t know'");
    expect(view.state.selection.main.head).toBe(
      "{f_veg} == 'don\\'t know'".length
    );
  });

  it('respects double quotes and does not double-close an already closed quote', () => {
    const view = editorWith('{f_veg} == "tr"', 14);
    applyOptionValue(view, 'tree', '"', 11, 14);
    expect(view.state.doc.toString()).toBe('{f_veg} == "tree"');
    expect(view.state.selection.main.head).toBe('{f_veg} == "tree"'.length);
  });

  it('automatically activates on typing quote and inserts the chosen option', async () => {
    const view = editorWith('{f_veg} == ');
    view.focus();
    view.dispatch({
      changes: {from: 11, insert: "'"},
      selection: {anchor: 12},
      userEvent: 'input.type',
    });
    await vi.waitFor(() => {
      expect(currentCompletions(view.state).length).toBe(4);
    });
    view.dispatch({
      changes: {from: 12, insert: 'hed'},
      selection: {anchor: 15},
      userEvent: 'input.type',
    });
    await vi.waitFor(() => {
      expect(currentCompletions(view.state).map(c => c.label)).toEqual([
        'hedge',
      ]);
    });
    const [top] = currentCompletions(view.state);
    if (typeof top.apply !== 'function') throw new Error('No apply function');
    top.apply(view, top, 11, 15);
    expect(view.state.doc.toString()).toBe("{f_veg} == 'hedge'");
    expect(view.state.selection.main.head).toBe("{f_veg} == 'hedge'".length);
  });

  it('closes the popup when the user manually types the closing quote', async () => {
    const view = editorWith('{f_soil} == ');
    view.focus();
    view.dispatch({
      changes: {from: 12, insert: "'loam"},
      selection: {anchor: 17},
      userEvent: 'input.type',
    });
    startCompletion(view);
    await vi.waitFor(() => {
      expect(currentCompletions(view.state).length).toBe(1);
    });
    // Closing the quote manually keeps the custom "Other" value and closes the popup.
    view.dispatch({
      changes: {from: 17, insert: "'"},
      selection: {anchor: 18},
      userEvent: 'input.type',
    });
    await vi.waitFor(() => {
      expect(currentCompletions(view.state)).toEqual([]);
    });
    expect(view.state.doc.toString()).toBe("{f_soil} == 'loam'");
  });

  it('does not merge @ field completions when typing @ inside a comparison quote', async () => {
    const fieldInsertOption: InsertOption = {
      kind: 'field',
      key: 'field:f_veg',
      value: 'f_veg',
      name: 'Vegetation',
      detail: '',
      location: '',
      keywords: [],
      keywordText: '',
    };
    const view = new EditorView({
      parent: document.body,
      state: EditorState.create({
        doc: '{f_soil} == ',
        selection: {anchor: 12},
        extensions: [
          catalogOf(catalog),
          insertOptionsOf([fieldInsertOption]),
          atCompletionExtension,
        ],
      }),
    });
    views.push(view);
    view.focus();
    view.dispatch({
      changes: {from: 12, insert: "'@custom"},
      selection: {anchor: 20},
      userEvent: 'input.type',
    });
    await vi.waitFor(() => {
      expect(currentCompletions(view.state).length).toBe(1);
    });
    const labels = currentCompletions(view.state).map(c => c.label);
    expect(labels).toEqual(['Other: @custom']);
    expect(labels).not.toContain('Vegetation');
  });

  it('offers a special "Default value: ..." option when the ref declares a string default', async () => {
    const doc = "{f_veg, 'not answered'} == '";
    expect(matchOptionComparison(doc, doc.length)).toEqual({
      ref: 'f_veg',
      defaultValue: 'not answered',
      quote: "'",
      quoteStart: doc.length - 1,
      query: '',
    });

    const view = editorWith("{f_veg, 'not answered'} == ");
    view.focus();
    const insertPos = "{f_veg, 'not answered'} == ".length;
    view.dispatch({
      changes: {from: insertPos, insert: "'"},
      selection: {anchor: insertPos + 1},
      userEvent: 'input.type',
    });
    await vi.waitFor(() => {
      expect(currentCompletions(view.state).length).toBeGreaterThan(0);
    });
    const browsing = currentCompletions(view.state);
    const defaultComp = browsing.find(c => c.label === 'not answered');
    expect(defaultComp?.displayLabel).toBe('Default value: not answered');

    // Typing a query matching the default filters down to it and inserts the raw default literal
    view.dispatch({
      changes: {from: insertPos + 1, insert: 'not'},
      selection: {anchor: insertPos + 4},
      userEvent: 'input.type',
    });
    await vi.waitFor(() => {
      expect(currentCompletions(view.state).map(c => c.displayLabel)).toEqual([
        'Default value: not answered',
      ]);
    });
    const [top] = currentCompletions(view.state);
    if (typeof top.apply !== 'function') throw new Error('No apply function');
    top.apply(view, top, insertPos, insertPos + 4);
    expect(view.state.doc.toString()).toBe(
      "{f_veg, 'not answered'} == 'not answered'"
    );
  });

  it('does not offer a redundant custom "Other:" entry when the query matches the ref default', async () => {
    const prefix = "{f_soil, 'not answered'} == ";
    const view = editorWith(prefix);
    view.focus();
    view.dispatch({
      changes: {from: prefix.length, insert: "'not answered"},
      selection: {anchor: prefix.length + 13},
      userEvent: 'input.type',
    });
    await vi.waitFor(() => {
      expect(currentCompletions(view.state).length).toBeGreaterThan(0);
    });
    const completions = currentCompletions(view.state);
    expect(completions.map(c => c.displayLabel)).toEqual([
      'Default value: not answered',
    ]);
  });

  it('handles empty-string default, predefined-matching default, empty strict field with default, and "Other: " prefix-only input', async () => {
    // Empty string default renders "Default value: ''"
    const emptyDefaultPrefix = "{f_veg, ''} == ";
    const emptyDefaultView = editorWith(emptyDefaultPrefix);
    emptyDefaultView.focus();
    emptyDefaultView.dispatch({
      changes: {from: emptyDefaultPrefix.length, insert: "'"},
      selection: {anchor: emptyDefaultPrefix.length + 1},
      userEvent: 'input.type',
    });
    await vi.waitFor(() => {
      expect(currentCompletions(emptyDefaultView.state).length).toBeGreaterThan(
        0
      );
    });
    expect(
      currentCompletions(emptyDefaultView.state).find(c => c.label === '')
        ?.displayLabel
    ).toBe("Default value: ''");

    // Predefined-matching default marks the existing option without duplicating it
    const matchPredefPrefix = "{f_veg, 'hedge'} == ";
    const matchPredefView = editorWith(matchPredefPrefix);
    matchPredefView.focus();
    matchPredefView.dispatch({
      changes: {from: matchPredefPrefix.length, insert: "'"},
      selection: {anchor: matchPredefPrefix.length + 1},
      userEvent: 'input.type',
    });
    await vi.waitFor(() => {
      expect(currentCompletions(matchPredefView.state).length).toBeGreaterThan(
        0
      );
    });
    const hedgeEntries = currentCompletions(matchPredefView.state).filter(
      c => c.label === 'hedge'
    );
    expect(hedgeEntries).toHaveLength(1);
    expect(hedgeEntries[0].displayLabel).toBe('Default value: hedge');

    // Empty strict choice field with a custom default still offers the default
    const emptyFieldCatalog = createChipCatalog({
      fields: {
        f_empty: choiceField('f_empty', 'Empty', 'Select', [], false),
      },
      views: {s1: {label: 'S1', fields: ['f_empty']}},
      viewsets: {f1: {label: 'F1', views: ['s1']}},
      customMetadataKeys: [],
      referenceableFieldIds: ['f_empty'],
    });
    const emptyFieldPrefix = "{f_empty, 'none'} == ";
    const emptyFieldView = new EditorView({
      parent: document.body,
      state: EditorState.create({
        doc: emptyFieldPrefix,
        selection: {anchor: emptyFieldPrefix.length},
        extensions: [catalogOf(emptyFieldCatalog), atCompletionExtension],
      }),
    });
    views.push(emptyFieldView);
    emptyFieldView.focus();
    emptyFieldView.dispatch({
      changes: {from: emptyFieldPrefix.length, insert: "'"},
      selection: {anchor: emptyFieldPrefix.length + 1},
      userEvent: 'input.type',
    });
    await vi.waitFor(() => {
      expect(currentCompletions(emptyFieldView.state).length).toBe(1);
    });
    expect(currentCompletions(emptyFieldView.state)[0].displayLabel).toBe(
      'Default value: none'
    );

    // Typing bare "Other: " without custom text does not offer an empty custom entry
    const soilPrefix = '{f_soil} == ';
    const soilView = editorWith(soilPrefix);
    soilView.focus();
    soilView.dispatch({
      changes: {from: soilPrefix.length, insert: "'Other: "},
      selection: {anchor: soilPrefix.length + 8},
      userEvent: 'input.type',
    });
    expect(
      currentCompletions(soilView.state).some(c => c.label === 'Other: ')
    ).toBe(false);
  });
});
