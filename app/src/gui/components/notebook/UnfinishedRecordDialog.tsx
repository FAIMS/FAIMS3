// SPDX-License-Identifier: Apache-2.0
import {EditableFormManagerHandle, useBackgroundTaskStore} from '@faims3/forms';
import {
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Typography,
} from '@mui/material';
import React, {useEffect, useRef, useState} from 'react';

/** How often to check whether photos and files have been stored. */
const ATTACHMENT_POLL_MS = 100;

type UnfinishedRecordDialogProps = {
  /** What the user asked to do, e.g. 'Log out' */
  label: string;
  /** The open form. A ref, as the form replaces its handle while saving. */
  formHandle: React.RefObject<EditableFormManagerHandle | null>;
  onStay: () => void;
  /** Called once everything is saved */
  onProceed: () => void;
  onSaveFailed: () => void;
};

/**
 * Asks before the user's session ends while a record is open for editing. Also
 * covers any background tasks, so that there is only one question to answer.
 *
 * Mount it only while asking: unmounting abandons a save that is under way.
 */
export const UnfinishedRecordDialog: React.FC<UnfinishedRecordDialogProps> = ({
  label,
  formHandle,
  onStay,
  onProceed,
  onSaveFailed,
}) => {
  const store = useBackgroundTaskStore();
  const findTasks = () =>
    store.evaluateScopeBoundary({leavingNotebook: true}).crossingTasks;
  // Held from when we asked, so the list does not empty as the tasks stop
  const [tasks] = useState(findTasks);
  const [saving, setSaving] = useState(false);

  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const failed = tasks.filter(task => task.status === 'failed');
  const running = tasks.filter(task => task.status !== 'failed');

  /** Wait for photos and files to be stored, and save the latest form values. */
  const saveForm = async () => {
    while (mounted.current) {
      if (formHandle.current?.isAttachmentSaving()) {
        await new Promise(resolve => setTimeout(resolve, ATTACHMENT_POLL_MS));
      } else if (formHandle.current?.hasPendingChanges()) {
        await formHandle.current.flushSave();
      } else {
        return;
      }
    }
  };

  const saveAndProceed = async (discardIds: string[] = []) => {
    setSaving(true);
    try {
      // Before stopping any tasks, so they carry on if the form cannot be saved
      await saveForm();
      if (!mounted.current) return;
      await store.stopAndCommitTaskIds(
        findTasks()
          .map(task => task.id)
          .filter(id => !discardIds.includes(id))
      );
      // Tasks save through the open form, which can leave it with changes
      await saveForm();
      if (mounted.current) onProceed();
    } catch {
      if (mounted.current) onSaveFailed();
    }
  };

  const thenLabel = `then ${label.charAt(0).toLowerCase()}${label.slice(1)}`;
  let proceedLabel = label;
  if (running.length > 0) proceedLabel = `Stop & save, ${thenLabel}`;
  else if (failed.length > 0) proceedLabel = `Try saving again, ${thenLabel}`;

  const taskNames = (list: typeof tasks) =>
    list.map(task => task.label).join(', ');

  return (
    <Dialog
      open
      onClose={onStay}
      maxWidth="sm"
      fullWidth
      data-testid="unfinished-record-dialog"
    >
      <DialogTitle>This record is not finished</DialogTitle>
      <DialogContent>
        <Typography variant="body2">
          What you have entered is saved on this device, and you can finish the
          record later.
        </Typography>
        {running.length > 0 && (
          <Typography variant="body2" sx={{mt: 1.5}}>
            Still running, and will be stopped and saved first:{' '}
            <b>{taskNames(running)}</b>
          </Typography>
        )}
        {failed.length > 0 && (
          <Typography variant="body2" color="error" sx={{mt: 1.5}}>
            Not saved, and will be lost unless saving works this time:{' '}
            <b>{taskNames(failed)}</b>
          </Typography>
        )}
      </DialogContent>
      <DialogActions
        disableSpacing
        sx={{px: 3, pb: 2, flexWrap: 'wrap', gap: 1}}
      >
        {/* Never disabled, so that a slow save cannot trap the user here */}
        <Button onClick={onStay}>Stay</Button>
        {failed.length > 0 && (
          <Button
            onClick={() => saveAndProceed(failed.map(task => task.id))}
            disabled={saving}
            variant="outlined"
            color="error"
          >
            Discard unsaved, {thenLabel}
          </Button>
        )}
        <Button
          onClick={() => saveAndProceed()}
          disabled={saving}
          variant="contained"
          startIcon={
            saving ? <CircularProgress size={16} color="inherit" /> : null
          }
        >
          {saving ? 'Saving…' : proceedLabel}
        </Button>
      </DialogActions>
    </Dialog>
  );
};
