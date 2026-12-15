// SPDX-License-Identifier: Apache-2.0
/**
 * @file One picker for everything an expression can use: fields, parent and
 * linked fields, notebook metadata, functions and constants. Browsing shows
 * them grouped by kind; typing shows one ranked list.
 */

import {
  Box,
  Checkbox,
  FormControlLabel,
  TextField,
  Typography,
} from '@mui/material';
import Autocomplete from '@mui/material/Autocomplete';
import {useMemo, useState} from 'react';
import {designerHtmlInput, INPUT_LIMITS} from '../../lib/input-limits';
import {
  INSERT_FILTER_LABELS,
  INSERT_GROUP_LABELS,
  INSERT_KIND_LABELS,
  INSERT_KINDS,
  type InsertKind,
  type InsertOption,
  type InsertSearchResult,
  searchInsertOptions,
} from '../../features/expression-editor/insertOptions';
import {
  renderFuzzysortHighlight,
  SearchResultContent,
} from '../../features/search';

export type ExpressionInsertAutocompleteProps = {
  /** Everything that can be inserted (see buildInsertOptions). */
  options: InsertOption[];
  /** Called with the chosen option. */
  onInsert: (option: InsertOption) => void;
  label?: string;
  placeholder?: string;
  size?: 'small' | 'medium';
  minWidth?: number | string;
  'data-testid'?: string;
};

/** Heading over the ranked list shown while searching. */
const SEARCH_GROUP_LABEL = 'Best matches';

// Every form offers fields, functions and constants. The kind filter only
// appears when there are more kinds than that to narrow down.
const KINDS_ALWAYS_PRESENT = 3;

/** Kind, then where a field lives, for the last line of a search result. */
const resultLocation = ({option}: InsertSearchResult): string =>
  option.location
    ? `${INSERT_KIND_LABELS[option.kind]} · ${option.location}`
    : INSERT_KIND_LABELS[option.kind];

/**
 * Compact autocomplete for inserting into an expression. Always acts as a
 * picker: the input clears after each selection. When the form offers more
 * than fields, functions and constants (parent fields, linked record fields
 * or metadata), a row of checkboxes lets the author hide whole kinds.
 */
export const ExpressionInsertAutocomplete = ({
  options,
  onInsert,
  label = 'Insert',
  placeholder = 'Search fields, functions and constants…',
  size = 'small',
  minWidth = 200,
  'data-testid': testId,
}: ExpressionInsertAutocompleteProps) => {
  const [query, setQuery] = useState('');
  /** Kinds the author has unticked in the filter. */
  const [hiddenKinds, setHiddenKinds] = useState<ReadonlySet<InsertKind>>(
    new Set()
  );

  /** How many options there are of each kind that has any. */
  const kindCounts = useMemo(
    () =>
      INSERT_KINDS.map(kind => ({
        kind,
        count: options.filter(option => option.kind === kind).length,
      })).filter(({count}) => count > 0),
    [options]
  );
  const showKindFilter = kindCounts.length > KINDS_ALWAYS_PRESENT;

  const results = useMemo(
    () =>
      searchInsertOptions(
        options.filter(option => !hiddenKinds.has(option.kind)),
        query
      ),
    [options, hiddenKinds, query]
  );
  const browsing = query.trim() === '';

  /** Show or hide one kind in the picker. */
  const toggleKind = (kind: InsertKind, shown: boolean) => {
    setHiddenKinds(current => {
      const next = new Set(current);
      if (shown) next.delete(kind);
      else next.add(kind);
      return next;
    });
  };

  const picker = (
    <Autocomplete
      options={results}
      value={null}
      inputValue={query}
      onInputChange={(_, newInput, reason) => {
        if (reason === 'input' || reason === 'clear') setQuery(newInput);
      }}
      onChange={(_, result) => {
        if (result) onInsert(result.option);
        setQuery('');
      }}
      getOptionLabel={result => result.option.name}
      isOptionEqualToValue={(result, selected) =>
        result.option.key === selected.option.key
      }
      // Ranking is handled by searchInsertOptions - disable MUI's own filter.
      filterOptions={found => found}
      // Browsing groups by kind. A ranked list mixes the kinds, so it sits
      // under one heading. Always grouped: MUI fails if groupBy comes and
      // goes while the list is open.
      groupBy={result =>
        browsing ? INSERT_GROUP_LABELS[result.option.kind] : SEARCH_GROUP_LABEL
      }
      noOptionsText="No matches"
      clearOnEscape
      data-testid={testId}
      size={size}
      sx={{minWidth}}
      renderOption={(props, result) => (
        <li
          {...props}
          key={result.option.key}
          style={{...props.style, display: 'flex', width: '100%'}}
        >
          <SearchResultContent
            title={
              result.option.title ??
              renderFuzzysortHighlight(
                result.fuzzysort?.[0],
                result.option.name
              )
            }
            detail={result.option.detail || null}
            location={
              browsing ? result.option.location || null : resultLocation(result)
            }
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

  if (!showKindFilter) return picker;

  return (
    <Box>
      {picker}
      <Box
        role="group"
        aria-label="Show in the Insert picker"
        sx={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'center',
          columnGap: 1.5,
          mt: 0.5,
        }}
      >
        {kindCounts.map(({kind, count}) => (
          <FormControlLabel
            key={kind}
            sx={{mr: 0}}
            control={
              <Checkbox
                size="small"
                sx={{p: 0.5}}
                checked={!hiddenKinds.has(kind)}
                onChange={event => toggleKind(kind, event.target.checked)}
              />
            }
            label={
              <Typography variant="caption" color="text.secondary">
                {INSERT_FILTER_LABELS[kind]} ({count})
              </Typography>
            }
          />
        ))}
      </Box>
    </Box>
  );
};
