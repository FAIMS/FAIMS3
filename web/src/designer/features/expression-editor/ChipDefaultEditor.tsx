// SPDX-License-Identifier: Apache-2.0
/**
 * @file "Value when blank" control shown in the chip popover. Edits the
 * default of one `{ref, default}` reference.
 */

import {
  Box,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import type {ExprType} from '@faims3/data-model';
import {useRef, useState} from 'react';
import {decodeDefault, encodeDefault} from './chipDefault';

/** Label of the control; also its accessible name. */
export const CHIP_DEFAULT_LABEL = 'Value when blank';

/** Props for {@link ChipDefaultEditor}. */
export type ChipDefaultEditorProps = {
  /** Expression type of the referenced field; picks the input. */
  exprType: ExprType;
  /** Current default literal, or undefined when the reference has none. */
  defaultSource: string | undefined;
  /** Called with the new default literal, or undefined to remove it. */
  onCommit: (source: string | undefined) => void;
};

/**
 * Input for a reference's default. Number and text fields commit on Enter
 * or when focus leaves; true/false commits on click. Clearing the input
 * removes the default. Escape cancels.
 */
export const ChipDefaultEditor = ({
  exprType,
  defaultSource,
  onCommit,
}: ChipDefaultEditorProps) => {
  const [text, setText] = useState(() =>
    decodeDefault(defaultSource, exprType)
  );
  const [error, setError] = useState<string | null>(null);
  // Set once the edit is committed or cancelled. Closing the popover blurs
  // the input, and that blur must not commit again.
  const doneRef = useRef(false);

  /** Validate and report the value if it changed. */
  const commit = (value: string) => {
    if (doneRef.current) return;
    const encoded = encodeDefault(value, exprType);
    if (!encoded.ok) {
      setError(encoded.error);
      return;
    }
    setError(null);
    if (encoded.source !== defaultSource) {
      doneRef.current = true;
      onCommit(encoded.source);
    }
  };

  if (exprType === 'boolean') {
    return (
      <Box sx={{px: 1, pb: 1}}>
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{display: 'block', mb: 0.5}}
        >
          {CHIP_DEFAULT_LABEL}
        </Typography>
        <ToggleButtonGroup
          exclusive
          size="small"
          aria-label={CHIP_DEFAULT_LABEL}
          value={text === '' ? null : text}
          onChange={(_event, next: string | null) => {
            setText(next ?? '');
            commit(next ?? '');
          }}
        >
          <ToggleButton value="true">true</ToggleButton>
          <ToggleButton value="false">false</ToggleButton>
        </ToggleButtonGroup>
      </Box>
    );
  }

  return (
    <Box sx={{px: 1, pb: 1, maxWidth: 320}}>
      <TextField
        label={CHIP_DEFAULT_LABEL}
        size="small"
        fullWidth
        type={exprType === 'number' ? 'number' : 'text'}
        value={text}
        error={error !== null}
        helperText={error ?? 'Used when the field is blank. Empty for none.'}
        onChange={event => setText(event.target.value)}
        onBlur={() => commit(text)}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit(text);
          } else if (event.key === 'Escape') {
            // Cancel: the popover closes on this key and discards the edit.
            doneRef.current = true;
          }
        }}
      />
    </Box>
  );
};
