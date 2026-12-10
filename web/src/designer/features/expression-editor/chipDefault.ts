// SPDX-License-Identifier: Apache-2.0
/**
 * @file Default values on expression chips: converts between the default
 * literal stored in `{ref, default}` and the text shown in the chip popover,
 * and rewrites the span in the document.
 */

import {type ExprType, scanExpressionReferences} from '@faims3/data-model';
import type {EditorView} from '@codemirror/view';

/** A complete `{ref}` span, as scanned from the document. */
export type RefSpan = ReturnType<typeof scanExpressionReferences>[number];

/** Input text converted to a default literal, or why it cannot be. */
export type EncodedDefault =
  | {ok: true; source: string | undefined}
  | {ok: false; error: string};

/**
 * Converts text entered for a default into the literal stored after the
 * comma. Empty text means no default.
 *
 * @param text - What the user entered.
 * @param type - Expression type of the referenced field.
 */
export const encodeDefault = (text: string, type: ExprType): EncodedDefault => {
  if (type === 'string') {
    if (text === '') return {ok: true, source: undefined};
    // A brace would end the reference early.
    if (/[{}]/.test(text)) {
      return {ok: false, error: 'A default cannot contain { or }'};
    }
    return {ok: true, source: `'${text.replace(/[\\']/g, '\\$&')}'`};
  }
  const trimmed = text.trim();
  if (trimmed === '') return {ok: true, source: undefined};
  if (type === 'boolean') {
    return trimmed === 'true' || trimmed === 'false'
      ? {ok: true, source: trimmed}
      : {ok: false, error: 'Choose true or false'};
  }
  const value = Number(trimmed);
  return Number.isFinite(value)
    ? {ok: true, source: String(value)}
    : {ok: false, error: 'Enter a number'};
};

/**
 * Converts a stored default literal into the text shown in the input.
 *
 * @param source - Default from `{ref, default}`, or undefined for none.
 * @param type - Expression type of the referenced field.
 */
export const decodeDefault = (
  source: string | undefined,
  type: ExprType
): string => {
  if (source === undefined) return '';
  if (type !== 'string') return source;
  const quote = source[0];
  const quoted =
    source.length >= 2 &&
    (quote === "'" || quote === '"') &&
    source.endsWith(quote);
  return quoted ? source.slice(1, -1).replace(/\\(.)/g, '$1') : source;
};

/**
 * The `{ref}` span a chip element stands for.
 *
 * @param view - Editor the chip belongs to.
 * @param chip - Chip element drawn by the chip extension.
 * @returns The span, or undefined when the chip is no longer in the editor.
 */
export const spanAtChip = (
  view: EditorView,
  chip: HTMLElement
): RefSpan | undefined => {
  if (!chip.isConnected || !view.dom.contains(chip)) return undefined;
  const from = view.posAtDOM(chip);
  return scanExpressionReferences(view.state.doc.toString()).find(
    span => span.from === from
  );
};

/**
 * Rewrites a span as `{ref}` or `{ref, default}`.
 *
 * @param view - Editor to change.
 * @param span - Span to rewrite.
 * @param source - New default literal, or undefined to remove the default.
 */
export const setSpanDefault = (
  view: EditorView,
  span: RefSpan,
  source: string | undefined
) => {
  const insert =
    source === undefined ? `{${span.ref}}` : `{${span.ref}, ${source}}`;
  view.dispatch({changes: {from: span.from, to: span.to, insert}});
};
