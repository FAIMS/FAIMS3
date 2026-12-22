// SPDX-License-Identifier: Apache-2.0
/**
 * @file Typing `@` in the expression opens a popup at the cursor to search
 * and insert a field, function or constant. Comparing a fixed-vocabulary
 * field with `==` or `!=` also opens a popup of that field's options.
 */

import {
  acceptCompletion,
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';
import {Compartment, Facet} from '@codemirror/state';
import {EditorView, keymap} from '@codemirror/view';
import {pickerInsert} from './callInsert';
import {
  INSERT_GROUP_LABELS,
  INSERT_KIND_LABELS,
  INSERT_KINDS,
  type InsertOption,
  searchInsertOptions,
} from './insertOptions';
import {
  findOpenStringLiteral,
  optionCompletionSource,
} from './optionCompletion';

/** Character that opens the popup. It has no other meaning in an expression. */
export const AT_TRIGGER = '@';

// The trigger and the query after it, up to the cursor. A brace, bracket, or
// quote ends the query, so the popup never reaches across a reference, call,
// or string literal.
const AT_QUERY = /@[^@{}()'"]*/;

/** Facet carrying the options the popup offers. Last value wins. */
export const insertOptionsFacet = Facet.define<InsertOption[], InsertOption[]>({
  combine: values => (values.length > 0 ? values[values.length - 1] : []),
});

/** Per-editor slot so new options can be swapped in without a new editor. */
const insertOptionsCompartment = new Compartment();

/**
 * Initial options extension for `EditorState.create`.
 *
 * @param options - From buildInsertOptions.
 */
export const insertOptionsOf = (options: InsertOption[]) =>
  insertOptionsCompartment.of(insertOptionsFacet.of(options));

/**
 * Transaction effect to swap the options after fields change.
 *
 * @param options - Replacement list.
 */
export const reconfigureInsertOptions = (options: InsertOption[]) =>
  insertOptionsCompartment.reconfigure(insertOptionsFacet.of(options));

/**
 * Replaces the typed `@query` with the chosen option: a function call with
 * the caret between its brackets, or a `{ref}`. Spacing and the comma
 * between function arguments are worked out by {@link pickerInsert}.a
 *
 * @param view - Editor to change.
 * @param option - The option chosen in the popup.
 * @param from - Position of the `@`.
 * @param to - End of the typed query.
 */
export const applyInsertOption = (
  view: EditorView,
  option: InsertOption,
  from: number,
  to: number
) => {
  const isFunction = option.kind === 'function';
  const text = isFunction ? `${option.value}()` : `{${option.value}}`;
  const edit = pickerInsert(
    view.state.doc.toString(),
    from,
    to,
    text,
    isFunction ? option.value.length + 1 : undefined
  );
  view.dispatch({
    changes: {from: edit.from, to: edit.to, insert: edit.insert},
    selection: {anchor: edit.caret},
  });
};

/**
 * Completion source for the `@` popup. With nothing after the `@` it lists
 * every option under its kind's heading; with a query it lists the ranked
 * results of {@link searchInsertOptions}, unfiltered and unsorted by
 * CodeMirror so the ranking holds.
 */
export const atCompletionSource = (
  context: CompletionContext
): CompletionResult | null => {
  // Treat `@` as a literal character inside any single- or double-quoted string.
  if (findOpenStringLiteral(context.state.doc.toString(), context.pos)) {
    return null;
  }
  const match = context.matchBefore(AT_QUERY);
  if (!match) return null;
  const query = match.text.slice(AT_TRIGGER.length);
  const browsing = query.trim() === '';
  const results = searchInsertOptions(
    context.state.facet(insertOptionsFacet),
    query
  );

  const options = results.map(({option}): Completion => {
    const kindLabel = INSERT_KIND_LABELS[option.kind];
    return {
      label: option.title ?? option.name,
      // The kind is in the heading while browsing; show it per row otherwise.
      detail: browsing
        ? option.location
        : option.location
          ? `${kindLabel} · ${option.location}`
          : kindLabel,
      info: option.detail || undefined,
      section: browsing
        ? {
            name: INSERT_GROUP_LABELS[option.kind],
            rank: INSERT_KINDS.indexOf(option.kind),
          }
        : undefined,
      apply: (view, _completion, from, to) =>
        applyInsertOption(view, option, from, to),
    };
  });

  return {from: match.from, to: context.pos, options, filter: false};
};

// Popup styling: follows the editor's font, with the detail in plain text.
const atCompletionTheme = EditorView.baseTheme({
  '.cm-tooltip.cm-tooltip-autocomplete': {
    borderRadius: '4px',
    fontFamily: 'inherit',
  },
  '.cm-tooltip.cm-tooltip-autocomplete > ul': {
    fontFamily: 'inherit',
    maxHeight: '16em',
  },
  '.cm-tooltip-autocomplete ul li': {
    padding: '4px 8px',
  },
  '.cm-tooltip-autocomplete .cm-completionDetail': {
    fontStyle: 'normal',
    opacity: 0.7,
    marginLeft: '0.75em',
  },
  '.cm-tooltip-autocomplete completion-section': {
    fontWeight: 600,
    opacity: 0.7,
    padding: '4px 8px',
  },
});

/**
 * The `@` and fixed-vocab option comparison popups: arrow keys move, Enter or
 * Tab inserts, Escape closes. Provide `@` options with {@link insertOptionsOf}
 * and field vocabularies via {@link catalogOf}.
 */
export const atCompletionExtension = [
  autocompletion({
    override: [optionCompletionSource, atCompletionSource],
    icons: false,
  }),
  // Tab accepts while the popup is open and moves focus as usual otherwise.
  keymap.of([{key: 'Tab', run: acceptCompletion}]),
  atCompletionTheme,
];
