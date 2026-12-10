// SPDX-License-Identifier: Apache-2.0
/**
 * @file Text inserted by the pickers: a reference or a function call, spaced
 * from its neighbours, with a comma added between function arguments.
 */

import {EXPRESSION_FUNCTION_NAMES} from '@faims3/data-model';

/** What to write, and where, for one picker insert. */
export type PickerInsert = {
  /** Start of the replaced range. */
  from: number;
  /** End of the replaced range. */
  to: number;
  /** Text to write over the range. */
  insert: string;
  /** Caret position after the insert. */
  caret: number;
};

/**
 * Whether a value inserted after `before` would be a further argument of a
 * function call: the caret is inside the brackets of a call, and a complete
 * value (not an operator, a comma or the opening bracket) comes before it.
 *
 * @param before - Expression text up to the caret.
 */
export const needsArgumentSeparator = (before: string): boolean => {
  let depth = 0;
  for (let i = before.length - 1; i >= 0; i--) {
    const ch = before[i];
    if (ch === '}') {
      // Skip a whole {reference}; its default may hold brackets.
      const open = before.lastIndexOf('{', i);
      if (open === -1) return false;
      i = open;
    } else if (ch === ')') {
      depth++;
    } else if (ch === '(') {
      if (depth > 0) {
        depth--;
        continue;
      }
      // The innermost open bracket: is it a function call?
      const name = /([A-Za-z_]\w*)\s*$/.exec(before.slice(0, i))?.[1];
      if (!name || !EXPRESSION_FUNCTION_NAMES.includes(name)) return false;
      return /[\w})'"]$/.test(before.slice(i + 1).trimEnd());
    }
  }
  return false;
};

/**
 * Works out the edit for inserting `text` at a selection. The text is
 * space-separated from adjacent tokens so it never fuses with them, except
 * next to brackets and commas. Inside a function call, a comma is added
 * before it when another argument comes first.
 *
 * @param doc - Whole expression.
 * @param from - Selection start.
 * @param to - Selection end.
 * @param text - Text to insert, e.g. `{f_abc}` or `avg()`.
 * @param caretOffset - Caret position within `text` afterwards; defaults to its end.
 */
export const pickerInsert = (
  doc: string,
  from: number,
  to: number,
  text: string,
  caretOffset: number = text.length
): PickerInsert => {
  const before = doc.slice(0, from);
  const after = doc.slice(to, to + 1);
  const suffix = after && !/[\s),]/.test(after) ? ' ' : '';
  if (needsArgumentSeparator(before)) {
    // Put the comma straight after the previous argument.
    const start = before.trimEnd().length;
    return {
      from: start,
      to,
      insert: `, ${text}${suffix}`,
      caret: start + 2 + caretOffset,
    };
  }
  const last = before.slice(-1);
  const prefix = last && !/[\s(]/.test(last) ? ' ' : '';
  return {
    from,
    to,
    insert: `${prefix}${text}${suffix}`,
    caret: from + prefix.length + caretOffset,
  };
};
