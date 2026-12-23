// SPDX-License-Identifier: Apache-2.0
import React, {useMemo, useState} from 'react';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import {
  Box,
  Chip,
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
  describeTaskOrigin,
  getTaskOrigins,
  isActiveTaskStatus,
  TaskOrigin,
} from '../types';
import {BackgroundTaskDrawer} from './BackgroundTaskDrawer';
import {renderTaskControlIcon} from './taskControlIcon';
import {
  getTaskActivity,
  getTaskProgressBar,
  getTaskStatusLabel,
  TaskStatusIcon,
} from './taskStatus';
import {TaskTypeChip} from './TaskTypeChip';

/** Shared by the bar's text so that its different sizes line up */
const LINE_HEIGHT = '20px';

/**
 * Above the page's own content, which uses up to 10, but below every overlay.
 * The lowest of those is the web camera (`pwa-camera-modal`), at 1000.
 */
const BAR_Z_INDEX = 100;

/** Used by TabbedSections.tsx to scroll sections clear of the bar */
export const BACKGROUND_TASK_BAR_ID = 'background-task-bar';

/** Applies `trayVisibility`. Failed tasks show unless hidden. */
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

/** The task the bar shows when there are several. */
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

/** What the bar says about how its task is going. */
function getBarDetail(task: BackgroundTaskSnapshot): string {
  return (
    (task.status === 'failed' ? task.error : undefined) ??
    // The problem matters more than the count or time it would replace
    (task.status === 'degraded' ? task.degradedReason : undefined) ??
    getTaskActivity(task) ??
    getTaskStatusLabel(task)
  );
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
  const isRecording =
    primary?.kind === 'continuous' && primary.status !== 'completing';

  const borderColor = isError
    ? theme.palette.error.main
    : isDegraded
      ? theme.palette.warning.main
      : isRecording
        ? theme.palette.error.light
        : theme.palette.primary.main;

  // Only named when it is not obvious: the task is not from the open record, or
  // there are others that it could be confused with. Uses every task, as the
  // drawer does, so that both give a record the same name.
  const spansRecords = new Set(visibleTasks.map(t => t.recordId)).size > 1;
  const origin =
    primary && (!primary.isRecordAttached || spansRecords)
      ? getTaskOrigins(allTasks).get(primary.recordId)
      : undefined;

  const progressValue = primary && getTaskProgressBar(primary)?.value;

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
                // Fills the row, so a one-line summary is still easy to tap
                alignSelf: 'stretch',
                gap: 1,
                minWidth: 0,
                flex: 1,
                cursor: 'pointer',
              }}
            >
              <Box
                role="img"
                aria-label={getTaskStatusLabel(primary)}
                sx={{
                  display: 'flex',
                  justifyContent: 'center',
                  // Fits every icon, so the text stays put between states
                  width: 20,
                  flexShrink: 0,
                }}
              >
                <TaskStatusIcon task={primary} />
              </Box>

              {/* One line on wide screens. On phones the name, origin (if
                  needed) and progress each get their own. Lines are cut short
                  rather than wrapped, so the bar stays the same height and
                  centred as the progress text changes. */}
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
                  {primary.typeBadge && (
                    <TaskTypeChip badge={primary.typeBadge} compact />
                  )}
                  <Typography
                    variant="body2"
                    noWrap
                    sx={{fontWeight: 600, lineHeight: LINE_HEIGHT}}
                  >
                    {primary.label}
                  </Typography>
                </Stack>
                {origin && <BarOrigin origin={origin} />}
                <Typography
                  variant="caption"
                  color={isError ? 'error' : 'text.secondary'}
                  noWrap
                  sx={{
                    lineHeight: LINE_HEIGHT,
                    // Keeps digits the same width, so counts don't jitter
                    fontVariantNumeric: 'tabular-nums',
                    // Problems can be long, unlike counts and times
                    flexShrink: {sm: isError || isDegraded ? 1 : 0},
                  }}
                >
                  {getBarDetail(primary)}
                  {progressValue !== undefined && ` · ${progressValue}%`}
                </Typography>
              </Stack>

              {extraCount > 0 && (
                <Chip
                  size="small"
                  color="primary"
                  variant="outlined"
                  role="img"
                  aria-label={`${extraCount} more`}
                  label={
                    <>
                      +{extraCount}
                      {/* On phones the task's name needs the room */}
                      <Box
                        component="span"
                        sx={{display: {xs: 'none', sm: 'inline'}}}
                      >
                        {' more'}
                      </Box>
                    </>
                  }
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
                      sx={{p: 1}}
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
                      {renderTaskControlIcon(control.icon)}
                    </IconButton>
                  </span>
                </Tooltip>
              ))}
              <Tooltip title="View all background tasks">
                <IconButton
                  size="small"
                  sx={{p: 1}}
                  aria-label="Open background tasks drawer"
                  onClick={() => setDrawerOpen(true)}
                >
                  <ExpandMoreIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            </Stack>
          </Box>

          {/* Work of unknown length has the spinner instead */}
          {progressValue !== undefined && (
            <LinearProgress
              variant="determinate"
              value={progressValue}
              aria-label={`${primary.label}: ${getBarDetail(primary)}`}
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

/** End of a long record name that is always shown */
const RECORD_NAME_TAIL_LENGTH = 8;

const CUT_SHORT = {
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'pre',
} as const;

/**
 * The form and record a task came from. If they do not fit, both are cut short,
 * but not the end of the record's name. HRIDs of one form often start the same
 * and end in a number, so without the end they look alike.
 */
const BarOrigin: React.FC<{origin: TaskOrigin}> = ({origin}) => {
  const {formLabel, recordName = ''} = origin;
  const tailStart =
    recordName.length > 2 * RECORD_NAME_TAIL_LENGTH
      ? recordName.length - RECORD_NAME_TAIL_LENGTH
      : 0;
  return (
    <Typography
      variant="caption"
      component="div"
      title={describeTaskOrigin(origin)}
      data-testid="background-task-bar-origin"
      sx={{
        display: 'flex',
        minWidth: 0,
        maxWidth: {sm: 260},
        lineHeight: LINE_HEIGHT,
        fontWeight: 600,
        // Set apart as a chip where it shares a line
        px: {sm: 1},
        border: {sm: 1},
        borderColor: {sm: 'divider'},
        borderRadius: {sm: 4},
      }}
    >
      {formLabel && (
        <Box component="span" sx={CUT_SHORT}>
          {formLabel}
        </Box>
      )}
      {formLabel && recordName && (
        <Box component="span" sx={{whiteSpace: 'pre'}}>
          {' · '}
        </Box>
      )}
      {tailStart > 0 && (
        <Box component="span" sx={CUT_SHORT}>
          {recordName.slice(0, tailStart)}
        </Box>
      )}
      <Box component="span" sx={{whiteSpace: 'pre', flexShrink: 0}}>
        {recordName.slice(tailStart)}
      </Box>
    </Typography>
  );
};
