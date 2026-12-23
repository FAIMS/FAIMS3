// SPDX-License-Identifier: Apache-2.0
import {App as CapacitorApp} from '@capacitor/app';
import {Capacitor} from '@capacitor/core';
import {DatabaseInterface, DataDocument, DataEngine} from '@faims3/data-model';
import {
  BackgroundTaskBar,
  BackgroundTaskProvider,
  BackgroundTaskServices,
  NavigateToFieldTarget,
  TaskAlertHost,
  useBackgroundTaskStore,
} from '@faims3/forms';
import React, {useCallback, useEffect, useMemo} from 'react';
import {useNavigate} from 'react-router-dom';
import {CAPACITOR_PLATFORM} from '../../../buildconfig';
import {getEditRecordRoute} from '../../../constants/routes';
import {useNotebookRoute} from '../../../context/notebookRoute';
import {selectActiveUser} from '../../../context/slices/authSlice';
import {compiledSpecService} from '../../../context/slices/helpers/compiledSpecService';
import {
  isActivatedProject,
  selectProjectById,
} from '../../../context/slices/projectSlice';
import {useAppSelector} from '../../../context/store';
import {createProjectAttachmentService} from '../../../utils/attachmentService';
import {tryLocalGetDataDb} from '../../../utils/database';
import {NotebookLeaveGuard} from './NotebookLeaveGuard';

/**
 * Bridges Capacitor native `appStateChange` events into the notebook's
 * `BackgroundTaskStore` so continuous tasks (e.g. GPSTrack) can flush buffered
 * samples immediately before iOS/Android suspends the WebView.
 */
const NativeLifecycleBridge: React.FC = () => {
  const store = useBackgroundTaskStore();

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let active = true;
    let removeListener: (() => Promise<void>) | undefined;

    void CapacitorApp.addListener('appStateChange', ({isActive}) => {
      if (!active) return;
      void store.emitAppEvent(isActive ? 'app:foreground' : 'app:background');
    }).then(handle => {
      if (!active) {
        void handle.remove();
        return;
      }
      removeListener = () => handle.remove();
    });

    return () => {
      active = false;
      void removeListener?.();
    };
  }, [store]);

  return null;
};

/**
 * Notebook-scoped shell hosting `BackgroundTaskProvider` and `BackgroundTaskBar`
 * above all record edit/view/list child routes.
 *
 * Living at `NOTEBOOK_ROUTE_PATH` ensures `lineage` and `notebook` tasks keep
 * running seamlessly across parent <-> child record transitions and section
 * swaps.
 */
export const NotebookBackgroundTaskShell: React.FC<{
  children: React.ReactNode;
}> = ({children}) => {
  const navigate = useNavigate();
  const {notebook} = useNotebookRoute();
  const {projectId} = notebook;
  const activeUser = useAppSelector(selectActiveUser);
  const project = useAppSelector(state =>
    projectId ? selectProjectById(state, projectId) : undefined
  );

  const uiSpec =
    project && isActivatedProject(project)
      ? compiledSpecService.getSpec(project.uiSpecificationId)
      : undefined;
  const dataDb =
    projectId && project ? tryLocalGetDataDb(projectId) : undefined;

  const services: BackgroundTaskServices | undefined = useMemo(() => {
    if (!projectId || !uiSpec || !dataDb || !activeUser) {
      return undefined;
    }
    return {
      dataEngine: () =>
        new DataEngine({
          dataDb: dataDb as DatabaseInterface<DataDocument>,
          uiSpec,
        }),
      attachmentEngine: () => createProjectAttachmentService(projectId),
      platform: CAPACITOR_PLATFORM,
      user: activeUser.username,
    };
  }, [projectId, uiSpec, dataDb, activeUser]);

  const onNavigateToField = useCallback(
    (target: NavigateToFieldTarget) => {
      navigate(
        getEditRecordRoute({
          ...notebook,
          recordId: target.recordId,
          mode: 'parent',
        }),
        {
          state: {
            mode: 'root',
            scrollTarget: {fieldId: target.fieldId},
          },
        }
      );
    },
    [navigate, notebook]
  );

  return (
    <BackgroundTaskProvider
      projectId={projectId ?? 'unknown'}
      mode="full"
      services={services}
      onNavigateToField={onNavigateToField}
    >
      <NativeLifecycleBridge />
      <NotebookLeaveGuard />
      <BackgroundTaskBar />
      <TaskAlertHost />
      {children}
    </BackgroundTaskProvider>
  );
};
