// SPDX-License-Identifier: Apache-2.0
/**
 * @file Autocomplete picker for expression functions, styled to match
 * ConstantSearchAutocomplete so the computed field editor's pickers read as
 * one set.
 */

import {TextField} from '@mui/material';
import Autocomplete from '@mui/material/Autocomplete';
import {useState} from 'react';
import {EXPRESSION_FUNCTION_INFO} from '@faims3/data-model';
import {designerHtmlInput, INPUT_LIMITS} from '../../lib/input-limits';
import {SearchResultContent} from '../../features/search';

export type FunctionSearchAutocompleteProps = {
  /** Called with the function name, e.g. avg. */
  onSelect: (name: string) => void;
  label?: string;
  placeholder?: string;
  size?: 'small' | 'medium';
  minWidth?: number | string;
  'data-testid'?: string;
};

/**
 * Compact autocomplete for inserting a function call. Always acts as a
 * picker: the input clears after each selection.
 */
export const FunctionSearchAutocomplete = ({
  onSelect,
  label = 'Insert function',
  placeholder = 'Search functions…',
  size = 'small',
  minWidth = 200,
  'data-testid': testId,
}: FunctionSearchAutocompleteProps) => {
  const [query, setQuery] = useState('');

  return (
    <Autocomplete
      options={EXPRESSION_FUNCTION_INFO}
      value={null}
      inputValue={query}
      onInputChange={(_, newInput, reason) => {
        if (reason === 'input' || reason === 'clear') setQuery(newInput);
      }}
      onChange={(_, option) => {
        if (option) onSelect(option.name);
        setQuery('');
      }}
      getOptionLabel={option => option.name}
      // Match on name or description so "average" finds avg.
      filterOptions={(options, state) => {
        const q = state.inputValue.trim().toLowerCase();
        if (!q) return options;
        return options.filter(
          o =>
            o.name.toLowerCase().includes(q) ||
            o.description.toLowerCase().includes(q)
        );
      }}
      noOptionsText="No matching functions"
      clearOnEscape
      data-testid={testId}
      size={size}
      sx={{minWidth}}
      renderOption={(props, option) => (
        <li
          {...props}
          key={option.name}
          style={{...props.style, display: 'flex', width: '100%'}}
        >
          <SearchResultContent
            title={option.signature}
            location={option.description}
          />
        </li>
      )}
      renderInput={params => (
        <TextField
          {...params}
          label={label}
          placeholder={placeholder}
          variant="outlined"
          slotProps={{
            ...params.slotProps,
            htmlInput: {
              ...(params.slotProps?.htmlInput as object | undefined),
              ...designerHtmlInput(INPUT_LIMITS.SHORT_TEXT_MAX_LENGTH),
            },
          }}
        />
      )}
    />
  );
};
