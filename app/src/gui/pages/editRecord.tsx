// SPDX-License-Identifier: Apache-2.0
import {
  AvpUpdateMode,
  DatabaseInterface,
  DataDocument,
  DataEngine,
  RecordID,
} from '@faims3/data-model';
import {
  AutoIncrementFieldRef,
  EditableFormManager,
  EditableFormManagerHandle,
  FormNavigationChildEntry,
  FormNavigationContext,
  FormNavigationContextSchema,
  FullFormConfig,
  RedirectInfo,
  useBackgroundTaskStore,
} from '@faims3/forms';
import {
  Alert,
  Button,
  CircularProgress,
  Snackbar,
  Stack,
  Typography,
} from '@mui/material';
import {useQuery} from '@tanstack/react-query';
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  useBlocker,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from 'react-router-dom';
import {
  config,
  CAPACITOR_PLATFORM,
  getAddressAutosuggestService,
  getMapConfig,
} from '../../buildconfig';
import {
  getEditRecordRoute,
  getViewRecordRoute,
  isWithinNotebook,
} from '../../constants/routes';
import {selectActiveUser} from '../../context/slices/authSlice';
import {compiledSpecService} from '../../context/slices/helpers/compiledSpecService';
import {isNotebookDesignLocked} from '../../context/slices/helpers/notebookDefinition';
import {
  isActivatedProject,
  projectUiDefinition,
  selectProjectById,
} from '../../context/slices/projectSlice';
import {useAppSelector} from '../../context/store';
import {useNotebookRoute} from '../../context/notebookRoute';
import {createProjectAttachmentService} from '../../utils/attachmentService';
import {useIsOnline, useUiSpecLayout} from '../../utils/customHooks';
import {tryLocalGetDataDb} from '../../utils/database';
import {NOTEBOOK_LIST_ROUTE} from '../../utils/remoteProjectRemoval';
import {useAutoIncrementService} from '../../utils/useIncrementerService';
import {getSessionChange} from '../../utils/useLeaveThen';
import {AutoIncrementEditForm} from '../components/autoincrement/edit-form';
import {NotebookDesignLockedAlert} from '../components/notebook/NotebookSchemaCompatibility';
import {UnfinishedRecordDialog} from '../components/notebook/UnfinishedRecordDialog';
import {useTaskLeavePrompt} from '../components/notebook/useTaskLeavePrompt';
import {theme} from '../themes';

const DEFAULT_LAYOUT: 'tabs' | 'inline' = 'tabs';

const DEFAULT_NAVIGATION_STATE: FormNavigationContext = {mode: 'root'};

type UseFormNavigationContextResult = FormNavigationContext;

/** Custom hook to parse out safely navigation context */
export function useFormNavigationContext(): UseFormNavigationContextResult {
  // Get react router nav state
  const location = useLocation();
  const result = FormNavigationContextSchema.safeParse(location.state);
  if (result.success) {
    return result.data;
  }

  if (config.debugApp && location.state !== null) {
    console.warn(
      'Invalid navigation state detected, falling back to root:',
      result.error
    );
  }

  return DEFAULT_NAVIGATION_STATE;
}

/**
 * Edit an existing record (or create via `mode=new`).
 *
 * Hooks are declared unconditionally so upstream notebook removal does not
 * violate the Rules of Hooks; see {@link tryLocalGetDataDb} and
 * `canLoadRecord` gating on queries.
 */
export const EditRecordPage = () => {
  const {recordId} = useParams<{recordId: RecordID}>();
  // The notebook this record sits in, and the way back out of it.
  const {notebook, notebookRoute} = useNotebookRoute();
  const {serverId, projectId} = notebook;

  // Get mode=XXX from the query params
  const [searchParams] = useSearchParams();
  const requestedMode = searchParams.get('mode') as AvpUpdateMode;

  const navigate = useNavigate();
  const activeUser = useAppSelector(selectActiveUser);
  const navigationContext = useFormNavigationContext();
  const taskStore = useBackgroundTaskStore();
  const project = useAppSelector(state =>
    projectId ? selectProjectById(state, projectId) : undefined
  );

  // Main page elements
  // - Header with 'back' button and record HRID
  // - breadcrumbs
  // - Tabbed view of the record (View, Edit, Info, Conflicts)
  //
  // Missing project/notebook redirects via useEffect below (upstream removal);
  // other missing route params are handled after hooks in the render section.

  const uiSpec =
    project && isActivatedProject(project)
      ? compiledSpecService.getSpec(project.uiSpecificationId)
      : undefined;
  const dataDb =
    projectId && project ? tryLocalGetDataDb(projectId) : undefined;

  // Gate queries and form wiring so hooks stay unconditional while the project
  // is torn down (upstream removal triggers redirect via useEffect below).
  const canLoadRecord = !!(
    serverId &&
    projectId &&
    recordId &&
    project &&
    uiSpec &&
    dataDb &&
    activeUser
  );

  // Backup redirect if the project vanishes while this page is mounted.
  useEffect(() => {
    if (serverId && projectId && !project) {
      navigate(NOTEBOOK_LIST_ROUTE, {replace: true});
    }
  }, [serverId, projectId, project, navigate]);

  // These are handlers passed back from the editable form to assist with
  // navigation management
  const [formHandle, setFormHandle] =
    useState<EditableFormManagerHandle | null>(null);
  const formHandleRef = useRef(formHandle);
  formHandleRef.current = formHandle;

  // Snackbar to explain when navigation is blocked due to pending saves
  const [navBlockedOpen, setNavBlockedOpen] = useState(false);

  // Snackbar to explain that the session was kept, as something did not save
  const [sessionKeptOpen, setSessionKeptOpen] = useState(false);

  // Are we resolving auto incrementer issues?
  const [resolvingAutoIncrementer, setResolvingAutoIncrementer] = useState<{
    ref: AutoIncrementFieldRef;
    onResolved: () => void;
  } | null>(null);

  /** Find the background tasks whose scope a navigation to this location crosses. */
  const evaluateDestinationScope = useCallback(
    (nextLocation: {pathname: string; state?: unknown}) => {
      const leavingNotebook = !isWithinNotebook(
        nextLocation.pathname,
        notebook
      );
      const recordMatch = nextLocation.pathname.match(/\/records\/([^/]+)$/);
      const nextRecordId = recordMatch
        ? decodeURIComponent(recordMatch[1])
        : null;
      const parsedState = FormNavigationContextSchema.safeParse(
        nextLocation.state
      );
      const nextLineageRecordIds =
        parsedState.success && parsedState.data.mode === 'child'
          ? parsedState.data.lineage.map(entry => entry.recordId)
          : [];
      return taskStore.evaluateScopeBoundary({
        nextRecordId,
        nextLineageRecordIds,
        leavingNotebook,
      });
    },
    [notebook, taskStore]
  );

  // Establish the blocker function (blocks on pending form saves, attachment
  // locks, background tasks whose scope boundary would be crossed, or ending the
  // session with the record open).
  const blocker = useBlocker(({currentLocation, nextLocation}) => {
    if (currentLocation.pathname === nextLocation.pathname) {
      return false;
    }
    if (formHandle && getSessionChange(nextLocation.state)) {
      return true;
    }
    if (
      formHandle?.hasPendingChanges() === true ||
      formHandle?.isAttachmentSaving() === true
    ) {
      return true;
    }
    const boundary = evaluateDestinationScope(nextLocation);
    return boundary.crossingTasks.length > 0;
  });

  // Logging out or changing user with the record open. This has its own prompt,
  // which also deals with pending saves and tasks.
  const sessionChange =
    blocker.state === 'blocked' && formHandle
      ? getSessionChange(blocker.location.state)
      : undefined;
  const isSessionChanging = sessionChange !== undefined;

  // Asks when a navigation would cross the scope of an active continuous task
  // (e.g. AudioRecorder or GPSTrack).
  const {
    setTasks: setLeaveTasks,
    showSaveFailed,
    prompt: taskLeavePrompt,
  } = useTaskLeavePrompt(blocker, {
    // Tasks cannot outlive the notebook, so only offer this inside it
    canKeepRunning:
      blocker.state === 'blocked' &&
      isWithinNotebook(blocker.location.pathname, notebook),
  });

  // React to blocked navigations: show save snackbar, auto-flush finite tasks,
  // or prompt the user when continuous tasks cross scope.
  useEffect(() => {
    if (blocker.state !== 'blocked') {
      setLeaveTasks([]);
      return;
    }

    // The notebook was removed and its local database closed, so there is
    // nowhere left to save to and nothing to wait for.
    if (!project) {
      blocker.proceed();
      return;
    }

    if (isSessionChanging) {
      setLeaveTasks([]);
      return;
    }

    const hasFormLock =
      formHandle?.hasPendingChanges() === true ||
      formHandle?.isAttachmentSaving() === true;
    if (hasFormLock) {
      setNavBlockedOpen(true);
      return;
    }

    const boundary = evaluateDestinationScope(blocker.location);
    if (boundary.blockTasks.length > 0) {
      setNavBlockedOpen(true);
      return;
    }
    if (boundary.confirmTasks.length > 0) {
      setLeaveTasks(boundary.confirmTasks);
      return;
    }
    if (
      boundary.flushTasks.length > 0 ||
      boundary.stopAndCommitTasks.length > 0 ||
      boundary.cancelTasks.length > 0
    ) {
      let cancelled = false;
      void (async () => {
        try {
          await taskStore.applyAutomaticExitPolicies(boundary);
          if (!cancelled) {
            blocker.proceed();
          }
        } catch {
          if (!cancelled) {
            showSaveFailed();
            blocker.reset();
          }
        }
      })();
      return () => {
        cancelled = true;
      };
    }

    blocker.proceed();
  }, [
    blocker,
    project,
    formHandle,
    isSessionChanging,
    evaluateDestinationScope,
    taskStore,
  ]);

  // Also show the snackbar on every browser back/forward attempt that would be blocked
  useEffect(() => {
    const handlePopState = () => {
      const shouldBlock =
        formHandle?.hasPendingChanges() === true ||
        formHandle?.isAttachmentSaving() === true;
      if (shouldBlock) {
        setNavBlockedOpen(true);
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, [formHandle]);

  const dataEngine = useCallback(() => {
    return new DataEngine({
      dataDb: dataDb as DatabaseInterface<DataDocument>,
      uiSpec: uiSpec!,
    });
  }, [dataDb, uiSpec]);

  // Fetch initial form data using TanStack Query for caching and loading states
  const {
    data: formData,
    isError,
    isPending,
    isRefetching,
    error,
  } = useQuery({
    queryKey: ['formData', recordId],
    queryFn: async () => {
      // Drain any in-flight detached background task write and adopt its
      // working revision lease before hydrating form state.
      const lease = await taskStore.prepareForAttach(recordId!);
      try {
        const existing = await dataEngine().form.getExistingFormData({
          recordId: recordId!,
          revisionId: lease?.revisionId,
        });
        return {
          ...existing,
          leasedRevisionId: lease?.revisionId,
          leasedHasCreatedWorkingRevision: lease?.hasCreatedWorkingRevision,
          leasedMode: lease?.mode,
        };
      } catch (err) {
        taskStore.cancelPrepareForAttach(recordId!);
        throw err;
      }
    },
    enabled: canLoadRecord,
    // Try offline
    networkMode: 'always',
    // Always refetch on mount to get fresh data
    refetchOnMount: 'always',
    // Don't cache this
    staleTime: 0,
    gcTime: 0,
  });

  // A link made while the record was being created still asks for 'new', but the
  // record may have been revised since, such as by "Go to field". Only a
  // revision with no parent can be saved in 'new' mode.
  const mode: AvpUpdateMode =
    requestedMode === 'new' && formData?.context.revision.parents.length
      ? 'parent'
      : requestedMode;

  // Release any pending attach barrier if the page unmounts before EditableFormManager mounts
  useEffect(() => {
    if (!recordId) return;
    return () => {
      taskStore.cancelPrepareForAttach(recordId);
    };
  }, [recordId, taskStore]);

  // Query to fetch the relevant viewset
  const relevantUiSpec = useUiSpecLayout({
    recordId: recordId ?? '',
    uiSpec: uiSpec!,
    dataDb: dataDb!,
    enabled: canLoadRecord,
  });

  // Generate attachment service for this project
  const attachmentEngine = useCallback(() => {
    return createProjectAttachmentService(projectId!);
  }, [projectId]);

  // Build the auto incrementer service
  const handleAutoIncrementIssue = useCallback(
    (fieldRefs: AutoIncrementFieldRef[], onResolved: () => void) => {
      console.log(
        'Callback fired - should set the auto incrementer to display'
      );
      if (fieldRefs.length > 0) {
        setResolvingAutoIncrementer({ref: fieldRefs[0], onResolved});
      }
    },
    []
  );
  const incrementerService = useAutoIncrementService({
    projectId: projectId ?? '',
    onIssue: handleAutoIncrementIssue,
  });

  const {isOnline} = useIsOnline();

  const formConfig: FullFormConfig | null = useMemo(() => {
    if (!canLoadRecord || !uiSpec || !dataDb) {
      return null;
    }

    const addressAutosuggestService = getAddressAutosuggestService();
    return {
      mode: 'full' as const,
      platform: CAPACITOR_PLATFORM,
      appName: config.mapAttribution,
      gpsTrackMaxPoints: config.gpsTrackMaxPoints,
      recordId: recordId!,
      projectId: projectId!,
      decodedToken: activeUser!.parsedToken,
      recordMode: mode,
      dataEngine,
      attachmentEngine,
      ...(addressAutosuggestService && {addressAutosuggestService}),
      getIsOnline: () => isOnline,
      mapConfig: getMapConfig,
      navigation: {
        navigateToRecordList: {
          label: 'Return to record list',
          navigate: () => {
            navigate(notebookRoute);
          },
        },
        // Takes you back to view record (note this is only shown if there are no
        // parent navigation history)
        navigateToViewRecord: params => {
          navigate(
            getViewRecordRoute({
              ...notebook,
              recordId: params.recordId,
            })
          );
        },
        toRecord: ({
          recordId: targetRecordId,
          mode: targetMode,
          stripNavigationEntry,
          addNavigationEntry,
          scrollTarget,
        }: {
          recordId: RecordID;
          mode: AvpUpdateMode;
          // If you want to push another navigation entry
          addNavigationEntry?: FormNavigationChildEntry;
          // If you want to strip the head nav entry (such as when returning to
          // parent) - how many to take
          stripNavigationEntry?: number;
          scrollTarget?: RedirectInfo;
        }) => {
          let newNavState: FormNavigationContext = navigationContext;
          if (newNavState.mode === 'root') {
            // If in root mode, stripping has no effect, but we can add
            if (addNavigationEntry !== undefined) {
              newNavState = {mode: 'child', lineage: [addNavigationEntry]};
            }
          } else if (newNavState.mode === 'child') {
            if (stripNavigationEntry !== undefined) {
              // Strip off the latest entry
              newNavState.lineage = newNavState.lineage.slice(
                0,
                -stripNavigationEntry
              );
            }
            if (addNavigationEntry !== undefined) {
              // Push new entry
              newNavState.lineage.push(addNavigationEntry);
            }
          }

          // Update scroll target as requested
          newNavState.scrollTarget = scrollTarget;

          navigate(
            getEditRecordRoute({
              ...notebook,
              recordId: targetRecordId,
              mode: targetMode,
            }),
            // Include navigation state
            {state: newNavState}
          );
        },
        getToRecordLink(params) {
          return getEditRecordRoute({
            ...notebook,
            recordId: params.recordId,
            mode,
          });
        },
        navigateToLink(to) {
          navigate(to);
        },
      },
      user: activeUser!.username,
      // Pass through the layout from the spec
      layout: relevantUiSpec.data?.layout ?? DEFAULT_LAYOUT,
      // Pass in the incrementer service
      incrementerService,
    };
  }, [
    // Be more careful with dependencies here to avoid unnecessary re-renders of
    // the editable form
    canLoadRecord,
    navigationContext,
    notebook,
    notebookRoute,
    recordId,
    mode,
    activeUser,
    relevantUiSpec.data,
    isOnline,
    dataEngine,
    attachmentEngine,
    incrementerService,
    navigate,
    uiSpec,
    dataDb,
  ]);

  const formLabel = formData
    ? uiSpec?.viewsets[formData.formId]?.label
    : undefined;

  const headingSlot: React.ReactNode | undefined = useMemo(() => {
    return formData ? (
      <Stack spacing={1}>
        <Typography variant="h3">
          {mode === 'new' ? 'Creating' : 'Editing'}
          {': '}
          {formLabel ?? formData.formId}
        </Typography>
        {mode === 'parent' && (
          <Typography variant="h4" color={theme.palette.text.secondary}>
            {formData.context.hrid}
          </Typography>
        )}
      </Stack>
    ) : undefined;
  }, [formData, formLabel, mode]);

  // Every return below that shows a page includes these: the blocker still
  // applies there, so without them a blocked navigation has no way forward.
  const leavePrompts = (
    <>
      {taskLeavePrompt}

      {sessionChange && (
        <UnfinishedRecordDialog
          key={sessionChange.id}
          label={sessionChange.label}
          formHandle={formHandleRef}
          onStay={() => blocker.reset?.()}
          onProceed={() => blocker.proceed?.()}
          onSaveFailed={() => {
            setSessionKeptOpen(true);
            blocker.reset?.();
          }}
        />
      )}
      <Snackbar
        open={sessionKeptOpen}
        autoHideDuration={6000}
        onClose={() => setSessionKeptOpen(false)}
        anchorOrigin={{vertical: 'bottom', horizontal: 'center'}}
      >
        <Alert severity="error" onClose={() => setSessionKeptOpen(false)}>
          Not everything could be saved, so you are still logged in to the same
          account.
        </Alert>
      </Snackbar>

      <Snackbar
        open={navBlockedOpen}
        autoHideDuration={2500}
        onClose={(_, reason) => {
          if (reason === 'clickaway') return;
          setNavBlockedOpen(false);
        }}
        anchorOrigin={{vertical: 'bottom', horizontal: 'center'}}
      >
        <Alert
          severity="info"
          variant="filled"
          onClose={() => setNavBlockedOpen(false)}
        >
          Saving form data and photos. Please wait...
        </Alert>
      </Snackbar>
    </>
  );

  // TODO: these missing info checks should probably just redirect back to the home page
  //  maybe with a flash message. (Missing project redirects via useEffect above.)
  if (!activeUser) {
    return (
      <>
        <div>Please log in to edit records.</div>
        {leavePrompts}
      </>
    );
  }

  if (!serverId || !projectId) {
    return null;
  }

  // Redirect in flight or prerequisites missing — render nothing until settled.
  if (!project || !dataDb) {
    return leavePrompts;
  }

  if (!uiSpec) {
    return (
      <>
        <div>UI Specification not found</div>
        {leavePrompts}
      </>
    );
  }

  if (!recordId) {
    return <div>Record ID not specified</div>;
  }

  // Design locked (incompatible schema): the compiled spec is the last good
  // design, fine for read-only viewing but never for accepting new data.
  if (isNotebookDesignLocked(project)) {
    return (
      <Stack spacing={2} sx={{p: 2}} data-testid="edit-record-design-locked">
        <NotebookDesignLockedAlert
          compatibility={project.schemaCompatibility}
        />
        <Button
          variant="outlined"
          onClick={() => navigate(getViewRecordRoute({...notebook, recordId}))}
        >
          Open read-only view
        </Button>
        {leavePrompts}
      </Stack>
    );
  }

  if (!formConfig) {
    return null;
  }

  return (
    <>
      <div>
        {isPending || isRefetching ? (
          <div>
            <CircularProgress />
          </div>
        ) : isError ? (
          <div>
            <p>
              An error occurred while fetching record data. Error:{' '}
              {error?.message ?? 'unknown'}.
            </p>
          </div>
        ) : formData?.context.revision.deleted ? (
          <Stack spacing={2} sx={{p: 2}}>
            <Alert severity="warning">
              This record has been deleted and cannot be edited.
            </Alert>
            <Button
              variant="outlined"
              onClick={() =>
                navigate(
                  getViewRecordRoute({
                    ...notebook,
                    recordId,
                  })
                )
              }
            >
              Open read-only view
            </Button>
            <Button variant="text" onClick={() => navigate(notebookRoute)}>
              {`Back to ${config.notebookName}`}
            </Button>
          </Stack>
        ) : (
          <>
            {resolvingAutoIncrementer !== null && (
              <AutoIncrementEditForm
                project_id={projectId}
                form_id={resolvingAutoIncrementer.ref.formId}
                // TODO how do we know this?
                field_id={resolvingAutoIncrementer.ref.fieldId}
                label={resolvingAutoIncrementer.ref.fieldLabel}
                open={!!resolvingAutoIncrementer}
                handleClose={async () => {
                  setResolvingAutoIncrementer(null);
                  // Notify child we are done - prompting a refresh
                  resolvingAutoIncrementer.onResolved();
                }}
              />
            )}
            <EditableFormManager
              // Force remount if record ID or FormID changes
              key={`${recordId}-${formData!.formId}`}
              headingSlot={headingSlot}
              recordLabel={formData!.context.hrid}
              initialWorkingRevisionId={formData!.leasedRevisionId}
              // A lease from creating the record (mode 'new') is on its first
              // revision, which has no parent. Editing in 'parent' mode needs
              // a revision of its own on top of that one.
              initialEdited={
                formData!.leasedHasCreatedWorkingRevision &&
                formData!.leasedMode === mode
              }
              mode={mode}
              initialData={formData!.data}
              revisionId={formData!.revisionId}
              existingRecord={formData!.context.record}
              metadataValues={projectUiDefinition(project)?.metadata.custom}
              formId={formData!.formId}
              activeUser={activeUser.username}
              recordId={recordId}
              config={formConfig}
              navigationContext={navigationContext}
              debugMode={config.debugApp}
              // This is a callback to set parent state from the component
              onReady={setFormHandle}
            />
          </>
        )}
      </div>

      {leavePrompts}
    </>
  );
};
