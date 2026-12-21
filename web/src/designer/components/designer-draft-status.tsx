// SPDX-License-Identifier: Apache-2.0

import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded';
import ErrorOutlineRoundedIcon from '@mui/icons-material/ErrorOutlineRounded';
import {Button, CircularProgress, Stack, Typography} from '@mui/material';
import type {DesignerDraftStatus} from '../integration/useDesignerDraftSession';
import {designerDraftStatusCopy} from '../integration/useDesignerDraftSession';

type DesignerDraftStatusLabelProps = {
  status: DesignerDraftStatus;
  errorMessage?: string;
  /** Shown beside a persistent save error so the open notebook can be kept as a file. */
  onDownloadJson?: () => void;
};

function DraftStatusIcon({status}: {status: DesignerDraftStatus}) {
  if (status === 'saving') {
    return (
      <CircularProgress
        size={16}
        thickness={5}
        aria-hidden
        data-testid="web-designer-draft-status-saving-icon"
        sx={{color: 'text.secondary'}}
      />
    );
  }
  if (status === 'error') {
    return (
      <ErrorOutlineRoundedIcon
        aria-hidden
        data-testid="web-designer-draft-status-error-icon"
        fontSize="small"
        sx={{color: 'error.main'}}
      />
    );
  }
  return (
    <CheckCircleRoundedIcon
      aria-hidden
      data-testid="web-designer-draft-status-saved-icon"
      fontSize="small"
      sx={{color: 'success.main'}}
    />
  );
}

/**
 * Autosave status in the editor toolbar, after Undo/Redo. Hidden until the
 * first edit; then local save progress, or a published confirmation.
 * Visible on Design, Info, and Setup.
 */
export function DesignerDraftStatusLabel({
  status,
  errorMessage,
  onDownloadJson,
}: DesignerDraftStatusLabelProps) {
  if (status === 'idle') {
    return null;
  }
  return (
    <Stack
      direction="row"
      spacing={0.75}
      data-testid="web-designer-draft-status"
      aria-live="polite"
      aria-atomic="true"
      sx={{alignItems: 'center', flexWrap: 'wrap'}}
    >
      <DraftStatusIcon status={status} />
      <Typography
        component="span"
        variant="body2"
        sx={{
          color: status === 'error' ? 'error.main' : 'text.secondary',
          fontWeight: 600,
        }}
      >
        {designerDraftStatusCopy(status, errorMessage)}
      </Typography>
      {status === 'error' && onDownloadJson ? (
        <Button
          size="small"
          variant="outlined"
          color="error"
          onClick={onDownloadJson}
          data-testid="web-designer-draft-download-json"
          sx={{textTransform: 'none', fontWeight: 700, py: 0.25}}
        >
          Download JSON
        </Button>
      ) : null}
    </Stack>
  );
}
