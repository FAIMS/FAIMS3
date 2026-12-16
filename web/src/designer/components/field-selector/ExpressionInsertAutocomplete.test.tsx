// SPDX-License-Identifier: Apache-2.0
/**
 * @file Component tests for the single expression insert picker.
 */
import {ThemeProvider} from '@mui/material/styles';
import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import type {FieldSearchEntry} from '../../features/field-search';
import {buildInsertOptions} from '../../features/expression-editor/insertOptions';
import globalTheme from '../../theme/index';
import {ExpressionInsertAutocomplete} from './ExpressionInsertAutocomplete';

const options = buildInsertOptions({
  fields: [
    {
      fieldId: 'f_1',
      label: 'Average depth',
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

/** Mount the picker in the designer theme; return its input and insert spy. */
const renderPicker = () => {
  const onInsert = vi.fn();
  render(
    <ThemeProvider theme={globalTheme}>
      <ExpressionInsertAutocomplete options={options} onInsert={onInsert} />
    </ThemeProvider>
  );
  return {input: screen.getByLabelText('Insert'), onInsert};
};

describe('ExpressionInsertAutocomplete', () => {
  afterEach(() => cleanup());

  it('groups the options by kind when browsing', () => {
    const {input} = renderPicker();
    fireEvent.mouseDown(input);
    expect(screen.getByText('Fields')).toBeTruthy();
    expect(screen.getByText('Parent fields')).toBeTruthy();
    expect(screen.getByText('Functions')).toBeTruthy();
    expect(screen.getByText('Constants')).toBeTruthy();
    expect(screen.queryByText('Linked record fields')).toBeNull();
  });

  it('ranks a function above a field that shares the word', () => {
    const {input} = renderPicker();
    fireEvent.change(input, {target: {value: 'average'}});
    const rows = screen.getAllByRole('option');
    expect(rows[0].textContent).toContain('avg(value, ...)');
    expect(rows[0].textContent).toContain('Function');
    expect(rows[1].textContent).toContain('Average depth');
    expect(rows[1].textContent).toContain('Field · Site › Measurements');
    expect(screen.queryByText('Functions')).toBeNull();
    expect(screen.getByText('Best matches')).toBeTruthy();
  });

  it('returns to the grouped list when the search is cleared', () => {
    const {input} = renderPicker();
    fireEvent.change(input, {target: {value: 'average'}});
    fireEvent.change(input, {target: {value: ''}});
    expect(screen.getByText('Functions')).toBeTruthy();
    expect(screen.queryByText('Best matches')).toBeNull();
  });

  it('reports the chosen option and clears the search', () => {
    const {input, onInsert} = renderPicker();
    fireEvent.change(input, {target: {value: 'calib'}});
    fireEvent.click(screen.getAllByRole('option')[0]);
    expect(onInsert).toHaveBeenCalledTimes(1);
    expect(onInsert.mock.calls[0][0]).toMatchObject({
      kind: 'parent',
      value: '_PARENT.f_9',
    });
    expect(input).toHaveProperty('value', '');
  });

  it('hides a kind that is unticked in the filter', () => {
    const {input} = renderPicker();
    const parentToggle = screen.getByRole('checkbox', {name: /Parents/});
    expect(parentToggle).toHaveProperty('checked', true);

    fireEvent.click(parentToggle);
    fireEvent.mouseDown(input);
    expect(screen.queryByText('Parent fields')).toBeNull();
    expect(screen.getByText('Fields')).toBeTruthy();
    fireEvent.change(input, {target: {value: 'calib'}});
    expect(screen.queryAllByRole('option')).toEqual([]);

    fireEvent.click(parentToggle);
    expect(screen.getAllByRole('option')[0].textContent).toContain(
      'Calibration factor'
    );
  });

  it('shows no filter when the form has only fields, functions and constants', () => {
    render(
      <ThemeProvider theme={globalTheme}>
        <ExpressionInsertAutocomplete
          options={options.filter(option => option.kind !== 'parent')}
          onInsert={vi.fn()}
        />
      </ThemeProvider>
    );
    expect(screen.queryAllByRole('checkbox')).toEqual([]);
  });

  it('reports the filter and follows the kinds it is given', () => {
    const onHiddenKindsChange = vi.fn();
    render(
      <ThemeProvider theme={globalTheme}>
        <ExpressionInsertAutocomplete
          options={options}
          onInsert={vi.fn()}
          hiddenKinds={new Set(['function'])}
          onHiddenKindsChange={onHiddenKindsChange}
        />
      </ThemeProvider>
    );
    expect(screen.getByRole('checkbox', {name: /Functions/})).toHaveProperty(
      'checked',
      false
    );

    fireEvent.click(screen.getByRole('checkbox', {name: /Parents/}));
    expect([...onHiddenKindsChange.mock.calls[0][0]].sort()).toEqual([
      'function',
      'parent',
    ]);
    // Still shown: the parent decides what is hidden.
    fireEvent.mouseDown(screen.getByLabelText('Insert'));
    expect(screen.getByText('Parent fields')).toBeTruthy();
    expect(screen.queryByText('Functions')).toBeNull();
  });

  it('can insert again straight after a search', () => {
    const {input, onInsert} = renderPicker();
    fireEvent.change(input, {target: {value: 'avg'}});
    fireEvent.click(screen.getAllByRole('option')[0]);
    fireEvent.mouseDown(input);
    fireEvent.click(screen.getByRole('option', {name: /^Average depth/}));
    expect(onInsert.mock.calls.map(call => call[0].key)).toEqual([
      'function:avg',
      'field:f_1',
    ]);
  });
});
