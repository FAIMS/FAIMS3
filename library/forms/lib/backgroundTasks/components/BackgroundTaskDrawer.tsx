// SPDX-License-Identifier: Apache-2.0
import React, {useId} from 'react';
import CloseIcon from '@mui/icons-material/Close';
import {
  Box,
  Button,
  Chip,
  Divider,
  Drawer,
  IconButton,
  LinearProgress,
  Stack,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import {useBackgroundTaskStore} from '../context';
import {
  BackgroundTaskSnapshot,
  describeTaskOrigin,
  getTaskOrigins,
  isActiveTaskStatus,
  TaskOrigin,
} from '../types';
import {renderTaskControlIcon} from './taskControlIcon';
import {
  getTaskActivity,
  getTaskProgressBar,
  getTaskStatusLabel,
  TaskStatusIcon,
} from './taskStatus';
import {TaskTypeChip} from './TaskTypeChip';

/** Props for `BackgroundTaskDrawer`; `tasks` are listed in the order given. */
export interface BackgroundTaskDrawerProps {
  open: boolean;
  onClose: () => void;
  tasks: BackgroundTaskSnapshot[];
}

/**
 * Detailed list of active and failed background tasks, and for a few seconds
 * those that have just finished.
 * Renders as a bottom sheet on mobile and a right-side drawer on desktop.
 */
export const BackgroundTaskDrawer: React.FC<BackgroundTaskDrawerProps> = ({
  open,
  onClose,
  tasks,
}) => {
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('sm'));
  const origins = [...getTaskOrigins(tasks)];

  return (
    <Drawer
      anchor={isMobile ? 'bottom' : 'right'}
      open={open}
      onClose={onClose}
      slotProps={{
        paper: {
          sx: isMobile
            ? {
                borderTopLeftRadius: 12,
                borderTopRightRadius: 12,
                maxHeight: '75dvh',
                // Portaled, so it misses the page's safe-area padding
                pb: 'env(safe-area-inset-bottom, 0px)',
              }
            : {
                width: 400,
                maxWidth: '100vw',
                pt: 'env(safe-area-inset-top, 0px)',
                pr: 'env(safe-area-inset-right, 0px)',
                pb: 'env(safe-area-inset-bottom, 0px)',
              },
        },
      }}
      data-testid="background-task-drawer"
    >
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          px: 2,
          py: 1.5,
          borderBottom: 1,
          borderColor: 'divider',
        }}
      >
        <Typography variant="subtitle1" sx={{fontWeight: 600}}>
          Background Tasks ({tasks.length})
        </Typography>
        <IconButton
          size="small"
          sx={{p: 1}}
          onClick={onClose}
          aria-label="Close background tasks"
        >
          <CloseIcon fontSize="small" />
        </IconButton>
      </Box>

      <Box sx={{p: 2, overflowY: 'auto', flex: 1}}>
        {tasks.length === 0 ? (
          <Typography
            variant="body2"
            color="text.secondary"
            sx={{textAlign: 'center', py: 4}}
          >
            No background tasks running.
          </Typography>
        ) : origins.length > 1 ? (
          <Stack spacing={2.5}>
            {origins.map(([recordId, origin]) => (
              <RecordGroup key={recordId} origin={origin}>
                <TaskList
                  tasks={tasks.filter(task => task.recordId === recordId)}
                  onClose={onClose}
                />
              </RecordGroup>
            ))}
          </Stack>
        ) : (
          <TaskList tasks={tasks} origin={origins[0][1]} onClose={onClose} />
        )}
      </Box>
      <StopAllFooter tasks={tasks} />
    </Drawer>
  );
};

/**
 * Stops and saves every task that has its own Stop button, and tries again to
 * save any that failed. Hidden when that is only one task, as its own button
 * does the same.
 */
const StopAllFooter: React.FC<{tasks: BackgroundTaskSnapshot[]}> = ({
  tasks,
}) => {
  const store = useBackgroundTaskStore();
  const stoppable = tasks.filter(
    task =>
      isActiveTaskStatus(task.status) &&
      task.controls.some(control => control.id === 'stop' && !control.disabled)
  );
  const unsaved = tasks.filter(
    task => task.status === 'failed' && task.hasUnsavedData
  );
  if (stoppable.length === 0 || stoppable.length + unsaved.length < 2) {
    return null;
  }

  const stopAll = () => {
    const ids = [...stoppable, ...unsaved].map(task => task.id);
    store.stopAndCommitTaskIds(ids).catch(() => {
      // Each task that could not be saved shows its own error and Retry button
    });
  };

  return (
    <Box sx={{p: 2, borderTop: 1, borderColor: 'divider', flexShrink: 0}}>
      <Button
        fullWidth
        variant="contained"
        color="error"
        startIcon={renderTaskControlIcon('stop')}
        sx={{minHeight: 44}}
        onClick={stopAll}
      >
        Stop & save all
      </Button>
    </Box>
  );
};

/** Tasks of one record, under its form and name. */
const RecordGroup: React.FC<{
  origin: TaskOrigin;
  children: React.ReactNode;
}> = ({origin, children}) => {
  const headingId = useId();
  return (
    <Box role="group" aria-labelledby={headingId}>
      <Typography
        id={headingId}
        component="h3"
        variant="subtitle2"
        sx={{
          px: 1,
          py: 0.5,
          mb: 1,
          borderRadius: 1,
          bgcolor: 'action.hover',
          fontWeight: 700,
          overflowWrap: 'anywhere',
        }}
      >
        {describeTaskOrigin(origin)}
      </Typography>
      {children}
    </Box>
  );
};

const TaskList: React.FC<{
  tasks: BackgroundTaskSnapshot[];
  /** Named on each task, if there is no heading to do so */
  origin?: TaskOrigin;
  onClose: () => void;
}> = ({tasks, origin, onClose}) => (
  <Stack spacing={1.5} divider={<Divider flexItem />}>
    {tasks.map(task => (
      <TaskItem key={task.id} task={task} origin={origin} onClose={onClose} />
    ))}
  </Stack>
);

const TaskItem: React.FC<{
  task: BackgroundTaskSnapshot;
  origin?: TaskOrigin;
  onClose: () => void;
}> = ({task, origin, onClose}) => {
  const store = useBackgroundTaskStore();
  const active = isActiveTaskStatus(task.status);
  const activity = getTaskActivity(task);
  const progressBar = getTaskProgressBar(task);
  const details = [
    origin?.recordName,
    // Usually the same as the title
    task.fieldLabel === task.label ? undefined : task.fieldLabel,
    !task.isRecordAttached && active ? 'record not open' : undefined,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <Box data-testid={`bg-task-item-${task.id}`}>
      <Stack direction="row" sx={{alignItems: 'center', columnGap: 0.75}}>
        <Typography
          variant="subtitle2"
          sx={{
            fontWeight: 600,
            flex: 1,
            minWidth: 0,
            overflowWrap: 'anywhere',
          }}
        >
          {task.label}
        </Typography>
        <Button
          size="small"
          variant="text"
          sx={{flexShrink: 0, whiteSpace: 'nowrap', minHeight: 36}}
          onClick={() => {
            store.navigateToTaskField(task.id);
            onClose();
          }}
        >
          Go to field
        </Button>
        {!active && (
          <IconButton
            size="small"
            sx={{p: 1}}
            onClick={() => store.dismissTask(task.id)}
            aria-label={`Dismiss ${task.label}`}
          >
            <CloseIcon fontSize="small" />
          </IconButton>
        )}
      </Stack>

      <Stack direction="row" sx={{alignItems: 'center', columnGap: 1.25}}>
        {task.typeBadge && <TaskTypeChip badge={task.typeBadge} />}
        <Stack direction="row" sx={{alignItems: 'center', columnGap: 0.5}}>
          <TaskStatusIcon task={task} />
          <Typography variant="caption" sx={{fontWeight: 600}}>
            {getTaskStatusLabel(task)}
          </Typography>
        </Stack>
      </Stack>

      {(origin?.formLabel || details) && (
        <Stack
          direction="row"
          sx={{alignItems: 'center', columnGap: 0.75, mt: 0.75}}
        >
          {origin?.formLabel && (
            <Chip
              size="small"
              variant="outlined"
              label={origin.formLabel}
              sx={{height: 20, maxWidth: '50%', flexShrink: 0}}
            />
          )}
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{minWidth: 0, overflowWrap: 'anywhere'}}
          >
            {details}
          </Typography>
        </Stack>
      )}

      {(activity || progressBar?.value !== undefined) && (
        <Stack
          direction="row"
          sx={{mt: 0.75, columnGap: 1, justifyContent: 'space-between'}}
        >
          <Typography variant="body2" sx={{fontVariantNumeric: 'tabular-nums'}}>
            {activity}
          </Typography>
          {progressBar?.value !== undefined && (
            <Typography
              variant="body2"
              sx={{fontVariantNumeric: 'tabular-nums'}}
            >
              {progressBar.value}%
            </Typography>
          )}
        </Stack>
      )}

      {progressBar && (
        <LinearProgress
          variant={
            progressBar.value === undefined ? 'indeterminate' : 'determinate'
          }
          value={progressBar.value}
          color={task.status === 'degraded' ? 'warning' : 'primary'}
          aria-label={`${task.label}: ${activity ?? getTaskStatusLabel(task)}`}
          sx={{mt: 0.75, borderRadius: 1}}
        />
      )}

      {task.degradedReason && (
        <Typography
          variant="caption"
          color="warning.dark"
          sx={{display: 'block', mt: 0.5}}
        >
          {task.degradedReason}
        </Typography>
      )}

      {task.error && (
        <Typography
          variant="caption"
          color="error"
          sx={{display: 'block', mt: 0.5}}
        >
          {task.error}
        </Typography>
      )}

      {task.controls.length > 0 && (
        <Stack direction="row" sx={{mt: 1.25, gap: 1, flexWrap: 'wrap'}}>
          {task.controls.map(control => (
            <Button
              key={control.id}
              size="small"
              variant={
                control.id === 'stop' || control.id === 'retry'
                  ? 'contained'
                  : 'outlined'
              }
              color={control.color ?? 'inherit'}
              disabled={control.disabled}
              startIcon={renderTaskControlIcon(control.icon)}
              sx={{whiteSpace: 'nowrap', minHeight: 36}}
              onClick={() => void store.dispatchAction(task.id, control.id)}
            >
              {control.label}
            </Button>
          ))}
        </Stack>
      )}
    </Box>
  );
};
