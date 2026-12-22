// SPDX-License-Identifier: Apache-2.0
import React, {useMemo, useState} from 'react';
import CancelIcon from '@mui/icons-material/Cancel';
import ErrorIcon from '@mui/icons-material/Error';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import PauseIcon from '@mui/icons-material/Pause';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import RefreshIcon from '@mui/icons-material/Refresh';
import StopIcon from '@mui/icons-material/Stop';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import {
  Box,
  Chip,
  CircularProgress,
  IconButton,
  LinearProgress,
  Paper,
  Stack,
  Tooltip,
  Typography,
  useTheme,
} from '@mui/material';
import {useAppBarHeight} from '../../hooks/useAppBarHeight';
import {useBackgroundTaskStore} from '../context';
import {useBackgroundTasks} from '../hooks';
import {
  BackgroundTaskSnapshot,
  describeTaskRecord,
  isActiveTaskStatus,
  TaskControlAction,
} from '../types';
import {BackgroundTaskDrawer} from './BackgroundTaskDrawer';

/** Shared by the bar's text so that its different sizes line up */
const LINE_HEIGHT = '20px';

/**
 * Above the page's own content, which uses up to 10, but below every overlay.
 * The lowest of those is the web camera (`pwa-camera-modal`), at 1000.
 */
const BAR_Z_INDEX = 100;

/** Used by TabbedSections.tsx to scroll sections clear of the bar */
export const BACKGROUND_TASK_BAR_ID = 'background-task-bar';

function shouldShowInBar(task: BackgroundTaskSnapshot): boolean {
  if (task.trayVisibility === 'hidden') return false;
  if (task.status === 'failed') return true;
  if (!isActiveTaskStatus(task.status)) return false;
  if (task.trayVisibility === 'on-error') return false;
  if (task.trayVisibility === 'when-detached') {
    return !task.isFieldMounted || !task.isRecordAttached;
  }
  return true;
}

function pickPrimaryTask(
  tasks: BackgroundTaskSnapshot[]
): BackgroundTaskSnapshot | undefined {
  // Priority: failed > degraded > continuous active > finite active
  return (
    tasks.find(t => t.status === 'failed') ??
    tasks.find(t => t.status === 'degraded') ??
    tasks.find(t => t.kind === 'continuous' && isActiveTaskStatus(t.status)) ??
    tasks.find(t => isActiveTaskStatus(t.status))
  );
}

function renderSmallIcon(icon?: TaskControlAction['icon']) {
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

/**
 * Compact persistent status bar rendered at the top of a notebook route shell
 * whenever one or more background tasks are active or need attention.
 *
 * Designed to stay slim and never collide with the bottom `MobileStepper` or
 * mobile virtual keyboard, while allowing one-tap Pause/Resume/Stop/Retry
 * controls across section swaps and child records.
 */
export const BackgroundTaskBar: React.FC = () => {
  const theme = useTheme();
  const store = useBackgroundTaskStore();
  const allTasks = useBackgroundTasks();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const appBarHeight = useAppBarHeight();

  const visibleTasks = useMemo(
    () => allTasks.filter(shouldShowInBar),
    [allTasks]
  );
  const primary = useMemo(() => pickPrimaryTask(visibleTasks), [visibleTasks]);

  if (!primary && !drawerOpen) {
    return null;
  }

  const extraCount = Math.max(0, visibleTasks.length - 1);
  const isError = primary?.status === 'failed';
  const isDegraded = primary?.status === 'degraded';
  const isPaused = primary?.status === 'paused';
  const isContinuousRunning =
    primary?.kind === 'continuous' &&
    (primary.status === 'running' || primary.status === 'degraded');

  const borderColor = isError
    ? theme.palette.error.main
    : isDegraded
      ? theme.palette.warning.main
      : primary?.kind === 'continuous'
        ? theme.palette.error.light
        : theme.palette.primary.main;

  const detail =
    (isError ? primary?.error : undefined) ?? primary?.progress?.label;

  // Show at most 2 quick inline actions in the compact bar; full controls live in the drawer
  const quickControls = (primary?.controls ?? []).slice(0, 2);

  return (
    <>
      {primary && (
        <Paper
          id={BACKGROUND_TASK_BAR_ID}
          elevation={2}
          role="region"
          aria-label="Active background tasks"
          data-testid="background-task-bar"
          sx={{
            position: 'sticky',
            top: appBarHeight,
            zIndex: BAR_Z_INDEX,
            mb: 1.5,
            borderLeft: 4,
            borderColor,
            borderRadius: 1,
            overflow: 'hidden',
          }}
        >
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 1,
              px: 1.5,
              py: 0.75,
              minHeight: 44,
            }}
          >
            {/* Status summary (click to open drawer) */}
            <Box
              role="button"
              tabIndex={0}
              onClick={() => setDrawerOpen(true)}
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setDrawerOpen(true);
                }
              }}
              sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 1,
                minWidth: 0,
                flex: 1,
                cursor: 'pointer',
              }}
            >
              {isError ? (
                <ErrorIcon
                  fontSize="small"
                  color="error"
                  sx={{flexShrink: 0}}
                />
              ) : isDegraded ? (
                <WarningAmberIcon
                  fontSize="small"
                  color="warning"
                  sx={{flexShrink: 0}}
                />
              ) : isContinuousRunning ? (
                <Box
                  aria-hidden
                  sx={{
                    width: 10,
                    height: 10,
                    borderRadius: '50%',
                    bgcolor: 'error.main',
                    flexShrink: 0,
                    '@keyframes bgTaskPulse': {
                      '0%': {opacity: 1, transform: 'scale(1)'},
                      '50%': {opacity: 0.35, transform: 'scale(0.85)'},
                      '100%': {opacity: 1, transform: 'scale(1)'},
                    },
                    animation: 'bgTaskPulse 1.4s ease-in-out infinite',
                  }}
                />
              ) : isPaused ? (
                <PauseIcon
                  fontSize="small"
                  color="action"
                  sx={{flexShrink: 0}}
                />
              ) : (
                <CircularProgress size={16} sx={{flexShrink: 0}} />
              )}

              {/* Two lines on phones and one on wider screens. Lines are cut
                  short rather than wrapped, so the bar stays the same height
                  and centred as the progress text changes. */}
              <Stack
                direction={{xs: 'column', sm: 'row'}}
                sx={{
                  minWidth: 0,
                  flex: 1,
                  columnGap: 1,
                  alignItems: {xs: 'stretch', sm: 'center'},
                }}
              >
                <Stack
                  direction="row"
                  sx={{alignItems: 'center', columnGap: 0.75, minWidth: 0}}
                >
                  <Typography
                    variant="body2"
                    noWrap
                    sx={{fontWeight: 600, lineHeight: LINE_HEIGHT}}
                  >
                    {primary.label}
                  </Typography>
                  {!primary.isRecordAttached && (
                    <Chip
                      size="small"
                      variant="outlined"
                      label={describeTaskRecord(primary)}
                      sx={{
                        // No room beside the name on phones; the drawer has it
                        display: {xs: 'none', sm: 'inline-flex'},
                        height: 20,
                        maxWidth: 220,
                        flexShrink: 0,
                        fontSize: '0.7rem',
                      }}
                    />
                  )}
                </Stack>
                {detail && (
                  <Typography
                    variant="caption"
                    color={isError ? 'error' : 'text.secondary'}
                    noWrap
                    sx={{
                      lineHeight: LINE_HEIGHT,
                      // Keeps digits the same width, so counts don't jitter
                      fontVariantNumeric: 'tabular-nums',
                      flexShrink: {sm: isError ? 1 : 0},
                    }}
                  >
                    {detail}
                  </Typography>
                )}
              </Stack>

              {extraCount > 0 && (
                <Chip
                  size="small"
                  color="primary"
                  variant="outlined"
                  label={`+${extraCount} more`}
                  sx={{height: 22, flexShrink: 0}}
                />
              )}
            </Box>

            {/* Quick inline controls */}
            <Stack
              direction="row"
              spacing={0.5}
              sx={{alignItems: 'center', flexShrink: 0}}
            >
              {quickControls.map(control => (
                <Tooltip key={control.id} title={control.label}>
                  <span>
                    <IconButton
                      size="small"
                      color={
                        control.color === 'error'
                          ? 'error'
                          : control.color === 'primary'
                            ? 'primary'
                            : 'default'
                      }
                      disabled={control.disabled}
                      aria-label={`${control.label} ${primary.label}`}
                      onClick={e => {
                        e.stopPropagation();
                        void store.dispatchAction(primary.id, control.id);
                      }}
                    >
                      {renderSmallIcon(control.icon)}
                    </IconButton>
                  </span>
                </Tooltip>
              ))}
              <Tooltip title="View all background tasks">
                <IconButton
                  size="small"
                  aria-label="Open background tasks drawer"
                  onClick={() => setDrawerOpen(true)}
                >
                  <ExpandMoreIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            </Stack>
          </Box>

          {primary.progress?.mode === 'determinate' &&
            typeof primary.progress.value === 'number' &&
            isActiveTaskStatus(primary.status) && (
              <LinearProgress
                variant="determinate"
                value={primary.progress.value}
                sx={{height: 2}}
              />
            )}
        </Paper>
      )}

      <BackgroundTaskDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        tasks={allTasks}
      />
    </>
  );
};
