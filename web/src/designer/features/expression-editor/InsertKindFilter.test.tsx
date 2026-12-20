// SPDX-License-Identifier: Apache-2.0
/**
 * @file Component tests for the `@` popup's kind checkboxes.
 */
import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import type {FieldSearchEntry} from '../field-search';
import {InsertKindFilter} from './InsertKindFilter';
import {buildInsertOptions} from './insertOptions';

const options = buildInsertOptions({
  fields: [
    {
      fieldId: 'f_1',
      label: 'Depth',
      id: 'f_1',
      helperText: '',
      advancedHelperText: '',
      viewSetLabel: 'Site',
      sectionLabel: 'Measurements',
    } as FieldSearchEntry,
  ],
  parentFields: [{ref: '_PARENT.f_9', label: 'Calibration factor'}],
  linkedFields: [],
  metadata: [],
});

describe('InsertKindFilter', () => {
  afterEach(() => cleanup());

  it('shows a ticked checkbox with a count for each kind present', () => {
    render(
      <InsertKindFilter
        options={options}
        hiddenKinds={new Set()}
        onChange={vi.fn()}
      />
    );
    expect(screen.getAllByRole('checkbox')).toHaveLength(4);
    expect(screen.getByRole('checkbox', {name: 'Parents (1)'})).toHaveProperty(
      'checked',
      true
    );
    expect(screen.queryByRole('checkbox', {name: /Linked/})).toBeNull();
  });

  it('reports the hidden kinds when a checkbox changes', () => {
    const onChange = vi.fn();
    render(
      <InsertKindFilter
        options={options}
        hiddenKinds={new Set(['function'])}
        onChange={onChange}
      />
    );
    expect(screen.getByRole('checkbox', {name: /Functions/})).toHaveProperty(
      'checked',
      false
    );

    fireEvent.click(screen.getByRole('checkbox', {name: /Parents/}));
    expect([...onChange.mock.calls[0][0]].sort()).toEqual([
      'function',
      'parent',
    ]);

    fireEvent.click(screen.getByRole('checkbox', {name: /Functions/}));
    expect([...onChange.mock.calls[1][0]]).toEqual([]);
  });

  it('renders nothing for a form with only fields, functions and constants', () => {
    const {container} = render(
      <InsertKindFilter
        options={options.filter(option => option.kind !== 'parent')}
        hiddenKinds={new Set()}
        onChange={vi.fn()}
      />
    );
    expect(container.innerHTML).toBe('');
  });
});
