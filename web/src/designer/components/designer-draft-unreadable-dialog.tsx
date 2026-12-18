// SPDX-License-Identifier: Apache-2.0

import {Button, DialogContentText} from '@mui/material';
import {DesignerDecisionDialog} from './designer-decision-dialog';
import {designerCancelButtonSx, designerDialogButtonSx} from './designer-style';

type DesignerDraftUnreadableDialogProps = {
  open: boolean;
  animationDuration: number;
  /** Present when a readable copy of the draft is available. */
  onDownload?: () => void;
  onDismiss: () => void;
};

const WITH_COPY =
  'Browser storage did not load this draft. Download a JSON copy, then continue. This notice will not appear again. If saving still fails, Download JSON stays next to the save error.';

const WITHOUT_COPY =
  'Browser storage did not load this draft, and no readable copy was found. Continue with the published design. The stored draft will not be overwritten.';

/**
 * One-time notice when the local draft cannot be read. Dismissing it is permanent
 * for this browser tab.
 */
export function DesignerDraftUnreadableDialog({
  open,
  animationDuration,
  onDownload,
  onDismiss,
}: DesignerDraftUnreadableDialogProps) {
  return (
    <DesignerDecisionDialog
      open={open}
      animationDuration={animationDuration}
      titleId="draft-unreadable-dialog-title"
      descriptionId="draft-unreadable-dialog-description"
      title="Could not read the local draft"
      closeTestId="web-designer-draft-unreadable-dismiss"
      onClose={onDismiss}
      actions={
        <>
          {onDownload ? (
            <Button
              variant="outlined"
              color="primary"
              onClick={onDownload}
              data-testid="web-designer-draft-unreadable-download"
              sx={designerDialogButtonSx}
            >
              Download JSON
            </Button>
          ) : null}
          <Button
            variant="outlined"
            color="inherit"
            onClick={onDismiss}
            autoFocus
            data-testid="web-designer-draft-unreadable-continue"
            sx={designerCancelButtonSx}
          >
            Continue
          </Button>
        </>
      }
    >
      <DialogContentText id="draft-unreadable-dialog-description">
        {onDownload ? WITH_COPY : WITHOUT_COPY}
      </DialogContentText>
    </DesignerDecisionDialog>
  );
}
