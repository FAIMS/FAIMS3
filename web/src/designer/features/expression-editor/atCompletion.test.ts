// SPDX-License-Identifier: Apache-2.0
/**
 * @file Tests for the `@` popup: what it offers for a typed query, and what
 * choosing an option writes into the expression.
 */
import {
  CompletionContext,
  currentCompletions,
  startCompletion,
} from '@codemirror/autocomplete';
import {EditorState} from '@codemirror/state';
import {EditorView} from '@codemirror/view';
import {afterEach, describe, expect, it, vi} from 'vitest';
import type {FieldSearchEntry} from '../field-search';
import {
  applyInsertOption,
  atCompletionExtension,
  atCompletionSource,
  insertOptionsOf,
  reconfigureInsertOptions,
} from './atCompletion';
import {buildInsertOptions, type InsertOption} from './insertOptions';

/** A field entry with only the parts the insert list reads. */
const field = (fieldId: string, label: string): FieldSearchEntry =>
  ({
    fieldId,
    label,
    id: fieldId,
    helperText: '',
    advancedHelperText: '',
    viewSetLabel: 'Site',
    sectionLabel: 'Measurements',
  }) as FieldSearchEntry;

const options = buildInsertOptions({
  fields: [field('f_1', 'Average depth'), field('f_2', 'Width')],
  parentFields: [{ref: '_PARENT.f_9', label: 'Calibration factor'}],
  linkedFields: [],
  metadata: [],
});

/** The option with the given key. */
const optionFor = (key: string): InsertOption => {
  const found = options.find(option => option.key === key);
  if (!found) throw new Error(`No option ${key}`);
  return found;
};

const views: EditorView[] = [];

/** An editor holding `doc` with the cursor at its end. */
const editorWith = (doc: string): EditorView => {
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc,
      selection: {anchor: doc.length},
      extensions: [insertOptionsOf(options), atCompletionExtension],
    }),
  });
  views.push(view);
  return view;
};

/** What the popup would offer with the cursor at the end of `doc`. */
const offered = (doc: string) => {
  const view = editorWith(doc);
  return atCompletionSource(
    new CompletionContext(view.state, doc.length, false)
  );
};

afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
});

describe('atCompletionSource', () => {
  it('offers nothing until an @ is typed', () => {
    expect(offered('')).toBeNull();
    expect(offered('{f_1} + av')).toBeNull();
  });

  it('lists every option under its kind heading straight after the @', () => {
    const result = offered('{f_1} + @');
    expect(result?.from).toBe(8);
    expect(result?.filter).toBe(false);
    expect(result?.options.length).toBe(options.length);
    const sections = result?.options.map(option =>
      typeof option.section === 'object' ? option.section.name : undefined
    );
    expect([...new Set(sections)]).toEqual([
      'Fields',
      'Parent fields',
      'Functions',
      'Constants',
    ]);
  });

  it('ranks a function ahead of a field that shares the word', () => {
    const result = offered('@average');
    expect(result?.options.map(option => option.label).slice(0, 2)).toEqual([
      'avg(value, ...)',
      'Average depth',
    ]);
    expect(result?.options[0].detail).toBe('Function');
    expect(result?.options[1].detail).toBe('Field · Site › Measurements');
    expect(result?.options[0].section).toBeUndefined();
  });

  it('covers the whole query, including spaces', () => {
    const result = offered('1 + @average d');
    expect(result?.from).toBe(4);
    expect(result?.to).toBe(14);
    expect(result?.options[0].label).toBe('Average depth');
  });

  it('does not reach back across a reference or a bracket', () => {
    expect(offered('@wid{f_1}')).toBeNull();
    expect(offered('@avg(')).toBeNull();
    expect(offered('avg(@wid')?.from).toBe(4);
  });

  it('treats @ as a literal inside open or closed string literals', () => {
    expect(offered("{f_1} == '@")).toBeNull();
    expect(offered("{f_1} == 'user@example")).toBeNull();
    expect(offered('{f_1} == "user@')).toBeNull();
    // Caret inside a closed string literal
    const closed = editorWith("{f_1} == 'user@example.com'");
    expect(
      atCompletionSource(new CompletionContext(closed.state, 15, false))
    ).toBeNull();
    // Does not reach back into an earlier closed string containing @
    expect(offered("'user@example.com' & ")).toBeNull();
    // Still works normally after a closed string literal
    expect(offered("{f_1} == 'user@example.com' && @wid")?.from).toBe(31);
  });

  it('uses options swapped in later', () => {
    const view = editorWith('@wid');
    view.dispatch({effects: reconfigureInsertOptions([])});
    const result = atCompletionSource(
      new CompletionContext(view.state, 4, false)
    );
    expect(result?.options).toEqual([]);
  });
});

describe('applyInsertOption', () => {
  /** Replace the `@query` at the end of `doc` with the option; mark the caret. */
  const afterChoosing = (doc: string, key: string) => {
    const view = editorWith(doc);
    applyInsertOption(view, optionFor(key), doc.lastIndexOf('@'), doc.length);
    const text = view.state.doc.toString();
    const caret = view.state.selection.main.head;
    return `${text.slice(0, caret)}|${text.slice(caret)}`;
  };

  it('replaces the query with a braced reference', () => {
    expect(afterChoosing('@wid', 'field:f_2')).toBe('{f_2}|');
    expect(afterChoosing('{f_1} + @wid', 'field:f_2')).toBe('{f_1} + {f_2}|');
    expect(afterChoosing('{f_1} +@cal', 'parent:_PARENT.f_9')).toBe(
      '{f_1} + {_PARENT.f_9}|'
    );
  });

  it('inserts a function call with the caret between the brackets', () => {
    expect(afterChoosing('@avg', 'function:avg')).toBe('avg(|)');
    expect(afterChoosing('2 * @average', 'function:avg')).toBe('2 * avg(|)');
  });

  it('adds the comma between function arguments', () => {
    expect(afterChoosing('avg(@wid', 'field:f_2')).toBe('avg({f_2}|');
    expect(afterChoosing('avg({f_1}@wid', 'field:f_2')).toBe(
      'avg({f_1}, {f_2}|'
    );
    expect(afterChoosing('avg({f_1} @wid', 'field:f_2')).toBe(
      'avg({f_1}, {f_2}|'
    );
  });

  it('inserts a constant', () => {
    expect(afterChoosing('@pi', 'constant:_CONSTANT.PI')).toBe(
      '{_CONSTANT.PI}|'
    );
  });
});

describe('the @ popup in an editor', () => {
  it('opens for a typed query and inserts the top result', async () => {
    const view = editorWith('2 * ');
    view.dispatch({
      changes: {from: 4, insert: '@avg'},
      selection: {anchor: 8},
      userEvent: 'input.type',
    });
    startCompletion(view);
    await vi.waitFor(() => {
      expect(currentCompletions(view.state).length).toBeGreaterThan(0);
    });
    const [top] = currentCompletions(view.state);
    expect(top.label).toBe('avg(value, ...)');
    if (typeof top.apply !== 'function') throw new Error('No apply function');
    top.apply(view, top, 4, 8);
    expect(view.state.doc.toString()).toBe('2 * avg()');
    expect(view.state.selection.main.head).toBe(8);
  });
});
