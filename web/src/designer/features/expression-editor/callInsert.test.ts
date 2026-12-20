// SPDX-License-Identifier: Apache-2.0
/**
 * @file Tests for the text the pickers insert into an expression.
 */
import {describe, expect, it} from 'vitest';
import {needsArgumentSeparator, pickerInsert} from './callInsert';

/** Applies a picker insert at the end of `doc`, marking the caret with `|`. */
const insertAtEnd = (doc: string, text: string, caretOffset?: number) => {
  const edit = pickerInsert(doc, doc.length, doc.length, text, caretOffset);
  const next = doc.slice(0, edit.from) + edit.insert + doc.slice(edit.to);
  return `${next.slice(0, edit.caret)}|${next.slice(edit.caret)}`;
};

describe('needsArgumentSeparator', () => {
  it('is true after an argument inside a function call', () => {
    expect(needsArgumentSeparator('avg({a}')).toBe(true);
    expect(needsArgumentSeparator('avg({a}, {b} ')).toBe(true);
    expect(needsArgumentSeparator('1 + sum({a, 0}')).toBe(true);
    expect(needsArgumentSeparator('avg(min({a}, {b})')).toBe(true);
    expect(needsArgumentSeparator('avg(12')).toBe(true);
  });

  it('is false straight after the bracket, a comma or an operator', () => {
    expect(needsArgumentSeparator('avg(')).toBe(false);
    expect(needsArgumentSeparator('avg({a}, ')).toBe(false);
    expect(needsArgumentSeparator('avg({a} + ')).toBe(false);
  });

  it('is false outside a function call', () => {
    expect(needsArgumentSeparator('')).toBe(false);
    expect(needsArgumentSeparator('{a}')).toBe(false);
    expect(needsArgumentSeparator('({a}')).toBe(false);
    expect(needsArgumentSeparator('avg({a}) + {b}')).toBe(false);
  });

  it('ignores brackets inside a reference default', () => {
    expect(needsArgumentSeparator("avg({a}) & {s, '('}")).toBe(false);
  });
});

describe('pickerInsert', () => {
  it('spaces a reference from the token before it', () => {
    expect(insertAtEnd('{a} +', '{b}')).toBe('{a} + {b}|');
    expect(insertAtEnd('', '{b}')).toBe('{b}|');
  });

  it('adds no space after an opening bracket', () => {
    expect(insertAtEnd('avg(', '{a}')).toBe('avg({a}|');
    expect(insertAtEnd('(', '{a}')).toBe('({a}|');
  });

  it('adds a comma between function arguments', () => {
    expect(insertAtEnd('avg({a}', '{b}')).toBe('avg({a}, {b}|');
    expect(insertAtEnd('avg({a} ', '{b}')).toBe('avg({a}, {b}|');
  });

  it('adds no space before a closing bracket or comma', () => {
    const edit = pickerInsert('avg()', 4, 4, '{a}');
    expect(edit).toEqual({from: 4, to: 4, insert: '{a}', caret: 7});
    expect(pickerInsert('avg({a})', 7, 7, '{b}').insert).toBe(', {b}');
  });

  it('places the caret inside an inserted call', () => {
    expect(insertAtEnd('{a} +', 'avg()', 4)).toBe('{a} + avg(|)');
    expect(insertAtEnd('sum({a}', 'avg()', 4)).toBe('sum({a}, avg(|)');
  });
});
