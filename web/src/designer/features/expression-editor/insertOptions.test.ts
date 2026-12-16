// SPDX-License-Identifier: Apache-2.0
/**
 * @file Tests for the single expression insert list and its ranked search.
 * The form deliberately has fields named like functions and their keywords.
 */
import {describe, expect, it} from 'vitest';
import type {FieldSearchEntry} from '../field-search';
import {
  buildInsertOptions,
  type InsertOption,
  searchInsertOptions,
  visibleInsertOptions,
} from './insertOptions';

/** A field entry with only the parts the insert list reads. */
const field = (
  fieldId: string,
  label: string,
  helperText = ''
): FieldSearchEntry =>
  ({
    fieldId,
    label,
    id: fieldId,
    helperText,
    advancedHelperText: '',
    viewSetLabel: 'Site',
    sectionLabel: 'Measurements',
  }) as FieldSearchEntry;

const options = buildInsertOptions({
  fields: [
    field('f_1', 'Average depth'),
    field('f_2', 'Avg temp'),
    field('f_3', 'Total count of samples'),
    field('f_4', 'Width', 'Measured across the summit'),
    field('f_5', 'Site name'),
    field('f_6', 'Minimum reading'),
  ],
  parentFields: [{ref: '_PARENT.f_9', label: 'Calibration factor'}],
  linkedFields: [{ref: 'f_link.f_8', label: 'Core › Cutter mass'}],
  metadata: [{ref: '_METADATA.season', label: 'season'}],
});

/** Keys of the results for a query, in order. */
const keys = (query: string) =>
  searchInsertOptions(options, query).map(result => result.option.key);

/** The first result for a query. */
const first = (query: string): InsertOption | undefined =>
  searchInsertOptions(options, query)[0]?.option;

describe('buildInsertOptions', () => {
  it('includes every kind with a unique key', () => {
    const kinds = new Set(options.map(o => o.kind));
    expect([...kinds].sort()).toEqual([
      'constant',
      'field',
      'function',
      'linked',
      'metadata',
      'parent',
    ]);
    expect(new Set(options.map(o => o.key)).size).toBe(options.length);
  });

  it('carries the reference or function name to insert', () => {
    expect(options.find(o => o.key === 'field:f_4')?.value).toBe('f_4');
    expect(options.find(o => o.kind === 'parent')?.value).toBe('_PARENT.f_9');
    expect(options.find(o => o.key === 'function:avg')?.value).toBe('avg');
    expect(options.find(o => o.name === 'PI')?.value).toBe('_CONSTANT.PI');
  });
});

describe('searchInsertOptions', () => {
  it('groups by kind and sorts by name when browsing', () => {
    const results = searchInsertOptions(options, '  ');
    expect(results.length).toBe(options.length);
    expect(
      results.map(r => r.option.kind).filter((k, i, a) => a[i - 1] !== k)
    ).toEqual([
      'field',
      'parent',
      'linked',
      'metadata',
      'function',
      'constant',
    ]);
    expect(results[0].option.name).toBe('Average depth');
  });

  it.each([
    ['avg', 'function:avg'],
    ['AVG', 'function:avg'],
    ['average', 'function:avg'],
    ['mean', 'function:avg'],
    ['aver', 'function:avg'],
    ['av', 'function:avg'],
    ['total', 'function:sum'],
    ['sum', 'function:sum'],
    ['count', 'function:count'],
    ['min', 'function:min'],
    ['minimum', 'function:min'],
    ['largest', 'function:max'],
    ['isblank', 'function:isBlank'],
    ['empty', 'function:isBlank'],
    ['pi', 'constant:_CONSTANT.PI'],
  ])('finds a function or constant first for "%s"', (query, key) => {
    expect(first(query)?.key).toBe(key);
  });

  it('lists fields that share the word straight after the function', () => {
    expect(keys('average').slice(0, 2)).toEqual(['function:avg', 'field:f_1']);
    expect(keys('avg').slice(0, 2)).toEqual(['function:avg', 'field:f_2']);
    expect(keys('min')).toContain('field:f_6');
  });

  it.each([
    ['width', 'field:f_4'],
    ['site', 'field:f_5'],
    ['calibration', 'parent:_PARENT.f_9'],
    ['cutter', 'linked:f_link.f_8'],
    ['season', 'metadata:_METADATA.season'],
    ['f_4', 'field:f_4'],
    ['summit', 'field:f_4'],
  ])('finds a field or reference first for "%s"', (query, key) => {
    expect(first(query)?.key).toBe(key);
  });

  it('ranks an exact field name with the exact matches', () => {
    expect(keys('width')[0]).toBe('field:f_4');
    expect(keys('avg temp')[0]).toBe('field:f_2');
  });

  it('returns nothing for a query that matches nothing', () => {
    expect(keys('zzzzqq')).toEqual([]);
  });

  it('honours the limit', () => {
    expect(searchInsertOptions(options, 'a', 3).length).toBe(3);
  });
});

describe('visibleInsertOptions', () => {
  it('drops the hidden kinds', () => {
    const visible = visibleInsertOptions(options, new Set(['linked', 'field']));
    const kinds = new Set(visible.map(option => option.kind));
    expect(kinds.has('linked')).toBe(false);
    expect(kinds.has('field')).toBe(false);
    expect(kinds.has('parent')).toBe(true);
    expect(kinds.has('function')).toBe(true);
  });

  it('returns the same list when nothing is hidden', () => {
    expect(visibleInsertOptions(options, new Set())).toBe(options);
  });

  it('ignores hidden kinds when no filter is offered', () => {
    const basic = options.filter(option =>
      ['field', 'function', 'constant'].includes(option.kind)
    );
    expect(visibleInsertOptions(basic, new Set(['field']))).toBe(basic);
  });
});
