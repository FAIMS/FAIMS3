// SPDX-License-Identifier: Apache-2.0
/* Provide the NotebookView component that allows different
 * UI components for different kinds of notebook, notably those that
 * have associated plans and those that do not
 */

import {
  Action,
  canEditProjectRecord,
  CompiledNotebookUiSpec,
  DatabaseInterface,
  DataDocument,
  DataEngine,
  FormUpdateData,
  MinimalRecordMetadata,
  ProjectStatus,
} from '@faims3/data-model';
import {useBackgroundTaskStore} from '@faims3/forms';
import DefaultNotebookView from './DefaultNotebookView';
import {addAlert} from '../../../context/slices/alertSlice';
import {selectActiveUser} from '../../../context/slices/authSlice';
import {compiledSpecService} from '../../../context/slices/helpers/compiledSpecService';
import {
  isNotebookDesignLocked,
  isPlaceholderNotebookDefinition,
} from '../../../context/slices/helpers/notebookDefinition';
import {
  isActivatedProject,
  Project,
  projectUiDefinition,
} from '../../../context/slices/projectSlice';
import {useAppDispatch, useAppSelector} from '../../../context/store';
import * as ROUTES from '../../../constants/routes';
import {
  invalidateProjectHydration,
  invalidateProjectRecordList,
  useIsAuthorisedTo,
  useIsRecordDownloadUnderway,
  useRecordList,
} from '../../../utils/customHooks';
import CircularLoading from '../ui/circular_loading';
import {getNotebookView, PlanChooser, resolvePlanViews} from './plans';
import {recordsClaimedBy} from './plans/planViewRecords';
import {useRecordAudit} from '../../../utils/apiHooks/notebooks';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {Stack} from '@mui/material';
import {config} from '../../../buildconfig';
import {
  NotebookSchemaDegradedAlert,
  NotebookSchemaIncompatibleView,
} from './NotebookSchemaCompatibility';
import {useQueryClient} from '@tanstack/react-query';
import {NotebookViewComponentProps} from './types';
import {localGetDataDb} from '../../../utils/database';
import {useNotebookRoute} from '../../../context/notebookRoute';
import {useNotebookTab, usePlanTab} from '../../../context/notebookViewTab';
import {useNavigate} from 'react-router-dom';
import NotebookSettings from './settings';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import {Button} from '@mui/material';
import {MetadataDisplayComponent} from './MetadataDisplay';
import {OverviewMap} from './OverviewMap';

type OverviewMapNotebookContextValue = {
  planRecords: MinimalRecordMetadata[];
  projectId: string;
  uiSpec: CompiledNotebookUiSpec;
};

const OverviewMapNotebookContext =
  createContext<OverviewMapNotebookContextValue | null>(null);

/**
 * Stable map host. Views render this by type identity; records arrive through
 * props or this context so a record-list poll cannot recreate the component
 * type and remount OpenLayers.
 */
function NotebookOverviewMap({
  records: plotted,
}: {
  records?: MinimalRecordMetadata[];
}) {
  const ctx = useContext(OverviewMapNotebookContext);
  if (!ctx) {
    return null;
  }
  return (
    <OverviewMap
      records={{allRecords: plotted ?? ctx.planRecords}}
      project_id={ctx.projectId}
      uiSpec={ctx.uiSpec}
    />
  );
}

type NotebookViewProps = {
  project: Project;
};

/**
 * NotebookView takes the place of the old default notebook component as the
 * way to display a notebook. It defaults to the old view but can be
 * overridden if there is a plan associated with the notebook that has
 * a custom view registered for it.
 *
 * Here we do as much of the work in preparing to render the notebook
 * as we can so that the renderer doesn't have to reference arbitrary
 * parts of the app state.
 *
 */
export function NotebookView({project}: NotebookViewProps) {
  const {schemaCompatibility} = project;
  const uiSpecificationId = isActivatedProject(project)
    ? project.uiSpecificationId
    : undefined;
  const uiSpecification = uiSpecificationId
    ? compiledSpecService.getSpec(uiSpecificationId)
    : undefined;
  const compileError = uiSpecificationId
    ? compiledSpecService.getCompileError(uiSpecificationId)
    : undefined;
  const waitedForSpec = useDelayedFlag(SPEC_WAIT_MS, !uiSpecification);

  // Tier: incompatible — the stored definition is either a placeholder or the
  // last good design kept so local data is not trapped. With a usable last
  // good design, render a read-only record list under the banner (create and
  // edit are blocked via `isNotebookDesignLocked`); otherwise show the
  // skeleton only.
  if (schemaCompatibility?.tier === 'incompatible') {
    const canBrowseLocalRecords =
      !!uiSpecification &&
      !compileError &&
      !isPlaceholderNotebookDefinition(projectUiDefinition(project));
    if (!canBrowseLocalRecords) {
      return (
        <NotebookSchemaIncompatibleView
          project={project}
          compatibility={schemaCompatibility}
          extraReason={compileError}
        />
      );
    }
    return (
      <Stack spacing={2}>
        <NotebookSchemaIncompatibleView
          project={project}
          compatibility={schemaCompatibility}
          variant="header"
        />
        <NotebookViewWithSpec
          project={project}
          uiSpecification={uiSpecification}
        />
      </Stack>
    );
  }

  if (!uiSpecification) {
    // Compilation threw (recorded by the service) — fail soft immediately.
    if (compileError) {
      return (
        <NotebookSchemaIncompatibleView
          project={project}
          compatibility={schemaCompatibility}
          extraReason={`The ${config.notebookName} design could not be compiled: ${compileError}`}
        />
      );
    }
    // Briefly allow for hydration; then stop spinning forever and explain.
    if (!waitedForSpec) {
      return <CircularLoading label="Loading" />;
    }
    return (
      <NotebookSchemaIncompatibleView
        project={project}
        compatibility={schemaCompatibility}
        extraReason={`The ${config.notebookName} design is not available on this device. Refresh the ${config.notebookName} list and try again.`}
      />
    );
  }

  return (
    <Stack spacing={2}>
      {schemaCompatibility?.tier === 'degraded' && (
        <NotebookSchemaDegradedAlert compatibility={schemaCompatibility} />
      )}
      <NotebookViewWithSpec
        project={project}
        uiSpecification={uiSpecification}
      />
    </Stack>
  );
}

/** How long to show the spinner for a missing compiled spec before failing soft. */
const SPEC_WAIT_MS = 2500;

/** Becomes true `ms` after `active` turns on; resets when `active` is false. */
function useDelayedFlag(ms: number, active: boolean): boolean {
  const [flag, setFlag] = useState(false);
  useEffect(() => {
    if (!active) {
      setFlag(false);
      return;
    }
    const handle = setTimeout(() => setFlag(true), ms);
    return () => clearTimeout(handle);
  }, [ms, active]);
  return flag;
}

/*
 * The core component is called when we know we have the compiled uiSpecification
 * This avoids conditional hooks in the main component
 */
function NotebookViewWithSpec({
  project,
  uiSpecification,
}: {
  project: Project;
  uiSpecification: CompiledNotebookUiSpec;
}) {
  const activeUser = useAppSelector(selectActiveUser);
  const [query, setQuery] = useState<string>('');
  const queryClient = useQueryClient();

  /** Whether the active user may edit this record: the project open, and the
   * record their own or anyone's. */
  const canEditRecord = useCallback(
    (record: MinimalRecordMetadata) =>
      !!activeUser &&
      project.status === ProjectStatus.OPEN &&
      canEditProjectRecord({
        decodedToken: activeUser.parsedToken,
        projectId: project.projectId,
        recordCreatedBy: record.createdBy,
        actingUserId: activeUser.username,
      }),
    [activeUser, project.status, project.projectId]
  );

  const isAllowedToAddRecords =
    useIsAuthorisedTo({
      action: Action.CREATE_PROJECT_RECORD,
      resourceId: project.projectId,
    }) &&
    project.status === ProjectStatus.OPEN &&
    // Never accept new data against a design this build cannot interpret.
    !isNotebookDesignLocked(project);

  // Records on the server may still be downloading into the local database:
  // while true, a record's absence from the lists proves nothing.
  const isDownloadingRecords = useIsRecordDownloadUnderway({
    serverId: project.serverId,
    projectId: project.projectId,
    syncMode: isActivatedProject(project)
      ? (project.database?.syncMode ?? 'none')
      : 'none',
  });

  // get the sync status of records in this project
  const recordStatus = useRecordAudit({
    projectId: project.projectId,
    listingId: project.serverId,
    username: activeUser?.username ?? '',
  });

  const records = useRecordList({
    query: query,
    // Profiling enabled when debugging
    enableProfiling: config.debugApp,
    projectId: project.projectId,
    filterDeleted: true,
    // refetch every 10 seconds (local only fetch - no network traffic here)
    metadataRefreshIntervalMs: 10000,
    uiSpecification: uiSpecification,
  });

  const refreshRecordList = useCallback(() => {
    invalidateProjectRecordList({
      client: queryClient,
      projectId: project.projectId,
      reset: true,
    });
    invalidateProjectHydration({
      client: queryClient,
      projectId: project.projectId,
      reset: true,
    });
  }, [queryClient, project.projectId]);

  // Set up the data engine for creating new records

  const dataDb = localGetDataDb(project.projectId);
  const dataEngine = useCallback(() => {
    return new DataEngine({
      dataDb: dataDb as DatabaseInterface<DataDocument>,
      uiSpec: uiSpecification,
    });
  }, [dataDb, uiSpecification]);

  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const taskStore = useBackgroundTaskStore();

  // Change plan is the way back to the chooser.
  const {notebook, showPlan} = useNotebookRoute();
  const {planId} = notebook;

  // The search filters the whole notebook, so a search left running on one
  // plan would thin what the next one sees, down to a map grid drawing cells
  // as unclaimed. Reset while rendering the new plan rather than in an effect,
  // so no frame ever draws one plan against another's filtered records.
  const [queriedPlanId, setQueriedPlanId] = useState(planId);
  if (queriedPlanId !== planId) {
    setQueriedPlanId(planId);
    setQuery('');
  }

  /**
   * Create a new record - function passed in to the view component to create new records,
   *  bundles up all of the app internal access that is needed to do this so that the
   *  view component can be self-contained.
   *
   * Create the record with possible initial data and navigate to the record edit page with mode=new
   * adds a planReference to the record if provided
   *
   * @param viewsetName The name of the viewset for the new record
   * @param data The initial data for the new record
   * @param planReference Optional plan reference for the new record
   */
  const createRecord = useCallback(
    async (
      viewsetName: string,
      data: Record<string, any>,
      planReference?: string
    ) => {
      // create the new record then navigate to its edit page with mode=new

      // Create the initial data for the new record in the right shape
      const initial: FormUpdateData = {};
      for (const [key, value] of Object.entries(data)) {
        initial[key] = {data: value};
      }

      if (!(activeUser && isAllowedToAddRecords)) return;

      try {
        // The engine tidies up after itself when applying initial data fails
        // (the half-created record is deleted before the error propagates),
        // so a rejection here always means no record exists.
        const {record} = await dataEngine().form.createRecord({
          formId: viewsetName,
          createdBy: activeUser.username,
          // Omit empty initial data so a data-less create is a single write
          initial: Object.keys(initial).length > 0 ? initial : undefined,
          planReference,
        });
        navigate(
          ROUTES.getEditRecordRoute({
            ...notebook,
            recordId: record._id,
            mode: 'new',
          })
        );
      } catch (err) {
        // Surface the error and resolve (do not rethrow): a caller awaiting
        // this to re-enable its UI must not see a rejection it would treat as
        // an unhandled failure.
        console.error('Failed to create record', viewsetName, err);
        dispatch(
          addAlert({
            message: 'Record could not be created',
            severity: 'error',
          })
        );
      }
    },
    [
      activeUser,
      isAllowedToAddRecords,
      dataEngine,
      navigate,
      notebook,
      dispatch,
    ]
  );

  /**
   * Create a related record and navigate to its edit page, writing both halves
   * of the link so the parent form reads as it would after an in-form create.
   */
  const createRelatedRecord = useCallback(
    async ({
      parentRecordId,
      parentFieldId,
    }: {
      parentRecordId: string;
      parentFieldId: string;
    }) => {
      if (!(activeUser && isAllowedToAddRecords)) return;

      // The link is written onto the parent, so editing it must be allowed
      // too, and a record absent from the list is one this user cannot see.
      const parentRecord = records.allRecords.find(
        record => record.recordId === parentRecordId
      );
      if (!parentRecord || !canEditRecord(parentRecord)) {
        dispatch(
          addAlert({
            message: 'You do not have permission to add to that record',
            severity: 'error',
          })
        );
        return;
      }

      let isChildCreated = false;
      try {
        const engine = dataEngine();
        // One writer at a time: a background task may be saving to the parent
        const record = await taskStore.runExclusiveForRecord(
          parentRecordId,
          async () => {
            // Read the head rather than trusting the record list, which the
            // notebook polls and can be a revision behind.
            const existing = await engine.form.getExistingFormData({
              recordId: parentRecordId,
            });
            // The engine derives the related form, the relation and its vocab pair
            // from the field, writes the new row's own edge, and hands back what
            // this field must hold. No open form here, so that goes in a revision.
            const {record: child, linked} =
              await engine.form.createRelatedRecord({
                parentRecordId,
                parentFieldId,
                createdBy: activeUser.username,
                parentFieldValue: existing.data?.[parentFieldId]?.data,
              });
            isChildCreated = true;

            const revision = await engine.form.createRevision({
              recordId: parentRecordId,
              revisionId: existing.revisionId,
              createdBy: activeUser.username,
            });
            // updateRevision replaces the revision's whole field map, so the
            // parent's other values go back with it rather than being dropped.
            await engine.form.updateRevision({
              revisionId: revision._id,
              recordId: parentRecordId,
              update: {
                ...existing.data,
                [parentFieldId]: {
                  ...existing.data?.[parentFieldId],
                  data: linked,
                },
              },
              mode: 'parent',
              updatedBy: activeUser.username,
              bumpRecordUpdatedAt: true,
            });
            return child;
          }
        );

        navigate(
          ROUTES.getEditRecordRoute({
            ...notebook,
            recordId: record._id,
            mode: 'new',
          })
        );
      } catch (err) {
        // Surface and resolve, like createRecord. The child is written first,
        // so a later failure leaves a record not listed on its parent.
        console.error('Failed to create related record', parentFieldId, err);
        dispatch(
          addAlert({
            message: isChildCreated
              ? 'Record was created but could not be linked to its parent'
              : 'Record could not be created',
            severity: 'error',
          })
        );
      }
    },
    [
      activeUser,
      isAllowedToAddRecords,
      canEditRecord,
      records.allRecords,
      dataEngine,
      navigate,
      notebook,
      dispatch,
      taskStore,
    ]
  );

  // View/Edit an existing record by navigating to the record view page
  const navigateToRecord = useCallback(
    (record: MinimalRecordMetadata) => {
      navigate(
        ROUTES.getViewRecordRoute({
          ...notebook,
          recordId: record.recordId,
        })
      );
    },
    [navigate, notebook]
  );

  // Every plan the notebook carries that has a view registered for it, and
  // which one the route addresses.
  const {
    plans: planViews,
    active: activePlan,
    showChooser,
  } = useMemo(
    () =>
      resolvePlanViews({
        uiDefinition: projectUiDefinition(project),
        planId,
        getView: getNotebookView,
      }),
    [project, planId]
  );

  // A plan's tab is its own, so a plan free to model screens or regions rather
  // than tabs leaves the tabs the default view carries alone.
  const notebookTab = useNotebookTab();
  const planTab = usePlanTab();
  const tab = activePlan ? planTab : notebookTab;

  // Every record the plan on screen claims. Scoping once here hands a plan view
  // and the map beside it one answer, rather than each scoping again. Without a
  // plan nothing reads these: the chooser and the default view take no props.
  const planRecords = useMemo(
    () =>
      activePlan
        ? recordsClaimedBy({
            records: records.allRecords,
            planId: activePlan.plan.planId,
          })
        : [],
    [records.allRecords, activePlan]
  );

  // Each of these is a component the views render, so React compares them by
  // reference: rebuild one and the subtree under it unmounts, losing its
  // state. Held apart from the props memo, which recomputes whenever the
  // record list polls, and keyed on only what each one actually reads.
  const NotebookSettingsView = useMemo(
    () => () => <NotebookSettings uiSpec={uiSpecification} />,
    [uiSpecification]
  );

  const MetadataView = useMemo(
    () => () => (
      <MetadataDisplayComponent
        project={project}
        templateId={project.templateId}
      />
    ),
    [project]
  );

  const overviewMapContextValue = useMemo(
    () => ({
      planRecords,
      projectId: project.projectId,
      uiSpec: uiSpecification,
    }),
    [planRecords, project.projectId, uiSpecification]
  );

  const components: NotebookViewComponentProps['components'] = useMemo(
    () => ({
      NotebookSettings: NotebookSettingsView,
      MetadataDisplayComponent: MetadataView,
      OverviewMap: NotebookOverviewMap,
    }),
    [NotebookSettingsView, MetadataView]
  );

  const props: NotebookViewComponentProps = useMemo(
    () => ({
      project,
      tab,
      plan: activePlan?.plan,
      uiSpecification: uiSpecification,
      actions: {
        refreshRecordList,
        setQuery,
        createRecord,
        createRelatedRecord,
        navigateToRecord,
        canEditRecord,
      },
      status: {
        // Never-loaded, not merely in-flight: the hook's isLoading stays true
        // after a failed initial fetch (which would otherwise present the
        // empty fallback list as a loaded, empty notebook) and goes false
        // once the list has loaded, even if a later background refetch fails
        // while it is still being served. The query refetches on an interval,
        // so an errored initial load is effectively still loading.
        isLoading: records.isLoading,
        isAllowedToAddRecords,
        // The record list is filtered to what the user may read; the hook
        // reports whether that filter can hide records, from the same token
        // the filter reads.
        canReadAllRecords: records.canReadAllRecords,
        isDownloadingRecords,
      },
      records: {
        planRecords,
        notebookRecords: records.allRecords,
        myRecords: records.myRecords,
        otherRecords: records.otherRecords,
        syncStatus: recordStatus.data ?? {status: {}, recordHashes: {}},
      },
      components,
    }),
    [
      project,
      uiSpecification,
      refreshRecordList,
      setQuery,
      createRecord,
      createRelatedRecord,
      navigateToRecord,
      canEditRecord,
      tab,
      isAllowedToAddRecords,
      isDownloadingRecords,
      records,
      recordStatus.data,
      planRecords,
      activePlan,
      components,
    ]
  );

  /** Wrap a tab in the shared overview-map host so OpenLayers is not remounted. */
  const withOverviewMap = (node: ReactNode) => (
    <OverviewMapNotebookContext.Provider value={overviewMapContextValue}>
      {node}
    </OverviewMapNotebookContext.Provider>
  );

  // more than one plan to pick from, and none picked yet
  if (showChooser) {
    return (
      <PlanChooser
        plans={planViews.map(({plan}) => plan)}
        heading={uiSpecification.settings.planChooserMarkdown}
        onSelect={showPlan}
      />
    );
  }

  // delegate to the plan view component
  if (activePlan) {
    const {Component} = activePlan;
    // Back leaves the notebook, so where there was a choice of plan to make,
    // this is the way back to it.
    return withOverviewMap(
      planViews.length > 1 ? (
        // No wrapper, so the plan view's own children stay direct children of the
        // page's Stack and a plan lays out the same however many sit beside it
        <>
          <Button
            size="small"
            startIcon={<ArrowBackIcon />}
            onClick={() => showPlan()}
            data-testid="plan-change"
            sx={{alignSelf: 'flex-start', textTransform: 'none'}}
          >
            Change plan
          </Button>
          <Component {...props} />
        </>
      ) : (
        <Component {...props} />
      )
    );
  }

  // Fallback: the default notebook view, on the same interface as plan views
  return withOverviewMap(<DefaultNotebookView {...props} />);
}
