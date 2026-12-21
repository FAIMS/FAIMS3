// SPDX-License-Identifier: Apache-2.0
/**
 * @file Checkboxes that choose which kinds of option the `@` popup lists.
 */

import {Box, Checkbox, FormControlLabel, Typography} from '@mui/material';
import {useMemo} from 'react';
import {
  hasInsertKindFilter,
  INSERT_FILTER_LABELS,
  INSERT_KINDS,
  type InsertKind,
  type InsertOption,
} from './insertOptions';

export type InsertKindFilterProps = {
  /** Everything that can be inserted (see buildInsertOptions). */
  options: InsertOption[];
  /** Kinds currently unticked. */
  hiddenKinds: ReadonlySet<InsertKind>;
  /** Called with the new set when a kind is ticked or unticked. */
  onChange: (hiddenKinds: ReadonlySet<InsertKind>) => void;
};

/**
 * A row of checkboxes, one per kind that has options, each with its count.
 * Renders nothing when the form offers only fields, functions and constants.
 */
export const InsertKindFilter = ({
  options,
  hiddenKinds,
  onChange,
}: InsertKindFilterProps) => {
  /** How many options there are of each kind that has any. */
  const kindCounts = useMemo(
    () =>
      INSERT_KINDS.map(kind => ({
        kind,
        count: options.filter(option => option.kind === kind).length,
      })).filter(({count}) => count > 0),
    [options]
  );

  if (!hasInsertKindFilter(options)) return null;

  /** Show or hide one kind in the `@` popup. */
  const toggleKind = (kind: InsertKind, shown: boolean) => {
    const next = new Set(hiddenKinds);
    if (shown) next.delete(kind);
    else next.add(kind);
    onChange(next);
  };

  return (
    <Box
      role="group"
      aria-label="Kinds listed after @"
      data-testid="insert-kind-filter"
      sx={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        columnGap: 1.5,
        mt: 0.5,
      }}
    >
      <Typography variant="caption" color="text.secondary">
        @ lists:
      </Typography>
      {kindCounts.map(({kind, count}) => (
        <FormControlLabel
          key={kind}
          sx={{mr: 0, ml: 0}}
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
  );
};
