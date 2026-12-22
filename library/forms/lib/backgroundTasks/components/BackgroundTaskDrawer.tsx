// SPDX-License-Identifier: Apache-2.0
import React from 'react';
import CancelIcon from '@mui/icons-material/Cancel';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import CloseIcon from '@mui/icons-material/Close';
import ErrorIcon from '@mui/icons-material/Error';
import PauseIcon from '@mui/icons-material/Pause';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import RefreshIcon from '@mui/icons-material/Refresh';
import StopIcon from '@mui/icons-material/Stop';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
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
  getTaskRecordName,
  isActiveTaskStatus,
  TaskControlAction,
} from '../types';

function renderControlIcon(icon?: TaskControlAction['icon']) {
  switch (icon) {
    case 'pause':
      return <PauseIcon fontSize="small" />;
    case 'resume':
      return <PlayArrowIcon fontSize="small" />;
    case 'stop':
      return <StopIcon fontSize="small" />;
    case 'cancel':
      return <CancelIcon fontSize="small" />;
    case 'retry':
      return <RefreshIcon fontSize="small" />;
    default:
      return null;
  }
}

export interface BackgroundTaskDrawerProps {
  open: boolean;
  onClose: () => void;
  tasks: BackgroundTaskSnapshot[];
}

/**
 * Detailed list of active, failed, and recently completed background tasks.
 * Renders as a bottom sheet on mobile and a right-side drawer on desktop.
 */
export const BackgroundTaskDrawer: React.FC<BackgroundTaskDrawerProps> = ({
  open,
  onClose,
  tasks,
}) => {
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('sm'));
  const store = useBackgroundTaskStore();

  const hasFinished = tasks.some(
    t => t.status === 'completed' || t.status === 'cancelled'
  );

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
                maxHeight: '75vh',
              }
            : {width: 400, maxWidth: '100vw'},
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
        <Stack direction="row" spacing={1} sx={{alignItems: 'center'}}>
          {hasFinished && (
            <Button size="small" onClick={() => store.clearCompleted()}>
              Clear finished
            </Button>
          )}
          <IconButton
            size="small"
            onClick={onClose}
            aria-label="Close background tasks"
          >
            <CloseIcon fontSize="small" />
          </IconButton>
        </Stack>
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
        ) : (
          <Stack spacing={1.5} divider={<Divider flexItem />}>
            {tasks.map(task => {
              const active = isActiveTaskStatus(task.status);
              const failed = task.status === 'failed';
              const degraded = task.status === 'degraded';
              const completed = task.status === 'completed';

              return (
                <Box key={task.id} data-testid={`bg-task-item-${task.id}`}>
                  <Stack
                    direction="row"
                    sx={{alignItems: 'center', columnGap: 0.75}}
                  >
                    {failed && <ErrorIcon fontSize="small" color="error" />}
                    {degraded && (
                      <WarningAmberIcon fontSize="small" color="warning" />
                    )}
                    {completed && (
                      <CheckCircleIcon fontSize="small" color="success" />
                    )}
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
                      sx={{flexShrink: 0, whiteSpace: 'nowrap'}}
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
                        onClick={() => store.dismissTask(task.id)}
                        aria-label={`Dismiss ${task.label}`}
                      >
                        <CloseIcon fontSize="small" />
                      </IconButton>
                    )}
                  </Stack>

                  <Stack
                    direction="row"
                    sx={{alignItems: 'center', columnGap: 0.75}}
                  >
                    {task.formLabel && (
                      <Chip
                        size="small"
                        label={task.formLabel}
                        sx={{
                          height: 20,
                          maxWidth: '50%',
                          flexShrink: 0,
                          fontWeight: 600,
                        }}
                      />
                    )}
                    <Typography
                      variant="caption"
                      color="text.secondary"
                      noWrap
                      sx={{minWidth: 0}}
                    >
                      {[
                        getTaskRecordName(task),
                        // Usually the same as the title above
                        task.fieldLabel === task.label
                          ? undefined
                          : task.fieldLabel,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                      {!task.isRecordAttached && active
                        ? ' (running in background)'
                        : ''}
                    </Typography>
                  </Stack>

                  {task.progress?.label && (
                    <Typography
                      variant="body2"
                      sx={{mt: 0.75, fontVariantNumeric: 'tabular-nums'}}
                    >
                      {task.progress.label}
                    </Typography>
                  )}

                  {active && task.progress && (
                    <LinearProgress
                      variant={
                        task.progress.mode === 'determinate' &&
                        typeof task.progress.value === 'number'
                          ? 'determinate'
                          : 'indeterminate'
                      }
                      value={task.progress.value}
                      color={degraded ? 'warning' : 'primary'}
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
                    <Stack
                      direction="row"
                      sx={{mt: 1.25, gap: 1, flexWrap: 'wrap'}}
                    >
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
                          startIcon={renderControlIcon(control.icon)}
                          sx={{whiteSpace: 'nowrap'}}
                          onClick={() =>
                            void store.dispatchAction(task.id, control.id)
                          }
                        >
                          {control.label}
                        </Button>
                      ))}
                    </Stack>
                  )}
                </Box>
              );
            })}
          </Stack>
        )}
      </Box>
    </Drawer>
  );
};
