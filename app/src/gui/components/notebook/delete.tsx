// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: meta.tsx
 * Description:
 *   TODO
 */

import {RecordDeleteConfirmDialog} from '@faims3/forms';
import {
  rolesCanDeleteProjectRecord,
  ProjectID,
  RecordID,
  RevisionID,
  setRecordAsDeleted,
} from '@faims3/data-model';
import DeleteIcon from '@mui/icons-material/Delete';
import {Button, IconButton} from '@mui/material';
import React from 'react';
import {useNavigate} from 'react-router-dom';
import {useNotebookRoute} from '../../../context/notebookRoute';
import {addAlert} from '../../../context/slices/alertSlice';
import {selectActiveUser} from '../../../context/slices/authSlice';
import {selectProjectById} from '../../../context/slices/projectSlice';
import {useAppDispatch, useAppSelector} from '../../../context/store';
import {localGetDataDb} from '../../../utils/database';
import {theme} from '../../themes';

type RecordDeleteProps = {
  projectId: ProjectID;
  /** Record document owner (`created_by`), for delete-my vs delete-all permission. */
  recordCreatedBy: string;
  recordId: RecordID;
  hrid?: string;
  revisionId: RevisionID | null;
  showLabel: boolean;
};

async function deleteFromDB({
  projectId,
  recordId,
  revisionId,
  userId,
}: {
  projectId: ProjectID;
  recordId: RecordID;
  revisionId: RevisionID | null;
  userId: string;
}) {
  await setRecordAsDeleted({
    dataDb: localGetDataDb(projectId),
    recordId: recordId,
    baseRevisionId: revisionId as RevisionID,
    userId: userId,
  });
}

export default function RecordDelete(props: RecordDeleteProps) {
  //console.debug('Delete props', props);
  const {projectId, recordId, revisionId, recordCreatedBy} = props;
  const [open, setOpen] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);
  const history = useNavigate();
  const {notebookRoute} = useNotebookRoute();
  const dispatch = useAppDispatch();
  const handleClickOpen = () => {
    setOpen(true);
  };
  const activeUser = useAppSelector(selectActiveUser)!;
  const project = useAppSelector(state => selectProjectById(state, projectId));

  const allowedToDelete =
    activeUser &&
    rolesCanDeleteProjectRecord({
      effectiveRoles: project?.effectiveRoles,
      recordCreatedBy,
      actingUserId: activeUser.username,
    });

  if (!allowedToDelete) {
    return null;
  }

  const handleClose = () => {
    setOpen(false);
  };

  const handleDelete = () => {
    setDeleting(true);
    deleteFromDB({
      projectId,
      recordId,
      revisionId,
      userId: activeUser.username,
    })
      .then(() => {
        const message = `Record ${recordId} deleted`;
        dispatch(
          addAlert({
            message: message,
            severity: 'success',
          })
        );
        handleClose();
        history(notebookRoute);
      })
      .catch(err => {
        console.error('Failed to delete', recordId, err);
        const message = `Record ${recordId} could not be deleted`;
        dispatch(
          addAlert({
            message: message,
            severity: 'error',
          })
        );
        handleClose();
      })
      .finally(() => setDeleting(false));
  };

  const recordHrid = props.hrid ?? recordId;

  return (
    <div>
      {props.showLabel ? (
        <Button
          data-testid="delete-btn"
          variant="outlined"
          color="error"
          onClick={handleClickOpen}
          startIcon={
            <DeleteIcon
              sx={{
                backgroundColor: theme.palette.background.lightBackground,
                color: theme.palette.highlightColor.main,
              }}
            />
          }
        >
          Delete Record
        </Button>
      ) : (
        <IconButton
          data-testid="delete-btn"
          aria-label="delete"
          onClick={handleClickOpen}
          sx={{
            backgroundColor: theme.palette.background.lightBackground,
            color: theme.palette.highlightColor.main,
          }}
        >
          <DeleteIcon />
        </IconButton>
      )}

      <RecordDeleteConfirmDialog
        open={open}
        onClose={handleClose}
        recordHrid={recordHrid}
        onConfirm={handleDelete}
        confirmLoading={deleting}
      />
    </div>
  );
}
