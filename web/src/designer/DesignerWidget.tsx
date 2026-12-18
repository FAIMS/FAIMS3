// SPDX-License-Identifier: Apache-2.0

import React, {useMemo, useState, useEffect, useCallback, useRef} from 'react';
import {Provider as ReduxProvider} from 'react-redux';
import {
  ThemeProvider,
  ScopedCssBaseline,
  Alert,
  Box,
  Button,
  Typography,
  AppBar,
  Toolbar,
  CircularProgress,
} from '@mui/material';
import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import {
  createMemoryRouter,
  RouterProvider,
  RouteObject,
  Navigate,
} from 'react-router-dom';
import {createDesignerStore} from './createDesignerStore';
import {createDesignerTheme} from './theme';
import type {
  DesignerDocumentMode,
  Notebook,
  NotebookWithHistory,
} from './state/initial';
import {slugify} from './domain/notebook/ids';
import {THEME} from '../lib/theme';
import {NotebookEditor} from './components/notebook-editor';
import {DesignerActionsProvider} from './state/designer-actions-context';
import {DesignerEditingProvider} from './state/editing-context';
import {InfoPanel} from './components/info-panel';
import {DesignPanel} from './components/design-panel';
import {SetupFormPanel} from './components/setup-form-panel';
import {config} from '@/constants';
import {FeedbackButton} from '@/components/feedback/feedback-dialog';
import {downloadFile} from '@/lib/utils';
import {
  designerDraftStorageKey,
  getDraft,
  readLocalDraftBackup,
  type DesignerDraftKey,
  type DesignerDraftRecord,
  type DesignerResourceKind,
} from './integration/draftStorage';
import {DesignerDraftUnreadableDialog} from './components/designer-draft-unreadable-dialog';
import {DesignerPublishDialog} from './components/designer-publish-dialog';
import {designerOverlayCloseButtonSx} from './components/designer-style';
import {DesignerCloseDraftDialog} from './components/designer-close-draft-dialog';
import {DesignerPublishConflictDialog} from './components/designer-publish-conflict-dialog';
import {DesignerStaleDraftDialog} from './components/designer-stale-draft-dialog';
import {
  resolveDesignerSessionNotebook,
  useDesignerDraftSession,
} from './integration/useDesignerDraftSession';
import {
  type DesignerLiveDesignSnapshot,
  uiSpecHashFromRecord,
} from './integration/notebookAdapters';
import {DesignerUiSpecConflictError} from './integration/useDesignerSaveMutation';

/**
 * @file Full-screen designer shell: hydrate notebook, Redux, memory router, local drafts, publish.
 */

/** Props for the full-screen notebook designer embedded in the main app. */
export interface DesignerWidgetProps {
  /** Initial notebook; undefined shows empty state until parent supplies data. */
  notebook?: NotebookWithHistory;
  /** Whether this session edits a notebook or a template (templates may carry plan templates). */
  designerMode?: DesignerDocumentMode;
  /** Used for the exported JSON filename (survey/template display name). */
  exportBaseName?: string;
  /**
   * Records already collected. Omit for templates.
   * Field delete warns when this is greater than 0 and the field existed at open.
   */
  existingRecordCount?: number;
  /** Called when the overlay should close. Publish is in-editor; this is not a PUT. */
  onClose: (notebookJsonFile: File | undefined) => void;
  /** Optional MUI theme merge or factory `(base) => theme` for host branding. */
  themeOverride?: Parameters<typeof ThemeProvider>[0]['theme'];
  /** Log Redux actions to the console. */
  debug?: boolean;
  /** Milliseconds to show the loading spinner before revealing the editor shell. */
  loadingDuration?: number;
  /** Fade/scale transition duration for enter and exit (ms). */
  animationDuration?: number;
  /** Scale factor when hidden (`scale(animationScale)` before fade-in). */
  animationScale?: number;
  /** Access token for in-app feedback. Omitted in tests that do not exercise it. */
  feedbackToken?: string;
  /** Signed-in user id (`user.user.id`) for origin-private draft keys. */
  userId?: string;
  /** Resource collection; a project draft must not load as a template. */
  resourceKind?: DesignerResourceKind;
  /** Project or template id. */
  resourceId?: string;
  /**
   * Host `useDesignerSaveMutation().mutateAsyncWithToast`. Runs the live PUT.
   * Autosave never calls this. Pass `ifMatch` (uiSpec hash) for a conditional
   * write; omit it only for confirmed overwrite after a 409.
   */
  publishNotebook?: (
    file: File,
    options?: {ifMatch?: string}
  ) => Promise<unknown>;
  /**
   * `uiSpecProperties.hash` of the live design at open. Used for If-Match and
   * stale-draft detection. The host overlay refetches the source before pinning
   * this for the session.
   */
  liveUiSpecHash?: string;
  /**
   * Fetch the current survey/template source. Used when switching to latest
   * after a 409 so the editor does not keep the overlay-open snapshot.
   */
  refreshLiveDesign?: () => Promise<DesignerLiveDesignSnapshot | void>;
}

function uiSpecHashFromPublishResult(result: unknown): string | undefined {
  if (!result || typeof result !== 'object') {
    return undefined;
  }
  return uiSpecHashFromRecord(result as {uiSpecProperties?: {hash?: unknown}});
}

/** Inject in-memory designerIdentifiers and reset undo stacks for a session. */
function withDesignerIdentifiers(
  notebook?: NotebookWithHistory
): NotebookWithHistory | undefined {
  if (!notebook?.metadata?.information || !notebook.uiSpec?.present) {
    return undefined;
  }

  const present = structuredClone(notebook.uiSpec.present);

  Object.values(present.fields).forEach(field => {
    if (!field.designerIdentifier) {
      field.designerIdentifier = crypto.randomUUID();
    }
  });

  return {
    metadata: notebook.metadata,
    uiSpec: {
      present,
      past: [],
      future: [],
    },
    planTemplates: notebook.planTemplates ?? [],
    plans: notebook.plans ?? [],
  };
}

function notebookExportBase(exportBaseName?: string): string {
  return (
    slugify(String(exportBaseName ?? config.notebookName)) ||
    config.notebookName
  );
}

const DRAFT_READ_ERROR =
  'Could not read the local draft. Download a JSON copy before you continue.';

function draftReadDismissKey(id: string): string {
  return `faims3:designer-draft-unreadable:${id}`;
}

/** Remember a dismissed unreadable-draft notice for this tab, including remounts. */
function isDraftReadDismissed(id: string): boolean {
  try {
    return sessionStorage.getItem(draftReadDismissKey(id)) === '1';
  } catch {
    return false;
  }
}

function dismissDraftRead(id: string) {
  try {
    sessionStorage.setItem(draftReadDismissKey(id), '1');
  } catch {
    // Dismissal still sticks for this mounted editor.
  }
}

function downloadNotebookJson(notebook: Notebook, exportBaseName?: string) {
  const json = JSON.stringify(notebook, null, 2);
  const base = notebookExportBase(exportBaseName);
  void downloadFile(
    new Blob([json], {type: 'application/json'}),
    `${base}-draft-backup.json`
  );
}

function notebookJsonFile(exported: Notebook, exportBaseName?: string): File {
  const json = JSON.stringify(exported, null, 2);
  const filename = `${notebookExportBase(exportBaseName)}.json`;
  return new File([json], filename, {
    type: 'application/json',
  });
}

function useDesignerTheme(themeOverride: DesignerWidgetProps['themeOverride']) {
  const baseTheme = useMemo(() => createDesignerTheme(THEME), []);
  return useMemo(() => {
    if (typeof themeOverride === 'function') {
      return themeOverride(baseTheme);
    }
    return {...baseTheme, ...themeOverride};
  }, [baseTheme, themeOverride]);
}

type DesignerTheme = ReturnType<typeof useDesignerTheme>;

/** Full-size centered region for draft lookup states inside the designer shell. */
const draftLookupShellSx = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  height: '100%',
  width: '100%',
} as const;

/**
 * Start a separate draft session for each user and resource. Without a
 * complete identity, open the editor without local draft persistence.
 */
export function DesignerWidget(props: DesignerWidgetProps) {
  const {userId, resourceKind, resourceId, themeOverride} = props;
  const theme = useDesignerTheme(themeOverride);
  const identity = useMemo(
    () =>
      userId && resourceKind && resourceId
        ? {userId, resourceKind, resourceId}
        : undefined,
    [userId, resourceKind, resourceId]
  );
  if (!identity) return <DesignerEditor {...props} theme={theme} />;
  return (
    <DraftLoader
      {...props}
      key={designerDraftStorageKey(identity)}
      identity={identity}
      theme={theme}
    />
  );
}

/**
 * Wait for the draft lookup before mounting the editor. A failed read opens
 * the editor without replacing an unreadable draft, and offers a JSON download.
 */
function DraftLoader({
  identity,
  theme,
  ...props
}: DesignerWidgetProps & {identity: DesignerDraftKey; theme: DesignerTheme}) {
  const storageKey = designerDraftStorageKey(identity);
  const [stored, setStored] = useState<DesignerDraftRecord | undefined | null>(
    null
  );
  const [readFailed, setReadFailed] = useState(false);
  const [dialogDismissed, setDialogDismissed] = useState(() =>
    isDraftReadDismissed(storageKey)
  );
  useEffect(() => {
    let active = true;
    getDraft(identity).then(
      draft => {
        if (active) setStored(draft);
      },
      async () => {
        const backup = await readLocalDraftBackup(identity).catch(
          () => undefined
        );
        if (!active) return;
        setReadFailed(true);
        setStored(backup);
      }
    );
    return () => {
      active = false;
    };
  }, [identity]);
  if (stored === null)
    return (
      <ThemeProvider theme={theme}>
        <Box sx={draftLookupShellSx}>
          <CircularProgress aria-label="Loading local draft" />
        </Box>
      </ThemeProvider>
    );
  return (
    <>
      <DesignerEditor
        {...props}
        theme={theme}
        stored={stored}
        draftReadFailed={readFailed}
      />
      <ThemeProvider theme={theme}>
        <DesignerDraftUnreadableDialog
          open={readFailed && !dialogDismissed}
          animationDuration={props.animationDuration ?? 300}
          onDownload={
            stored
              ? () => downloadNotebookJson(stored.draft, props.exportBaseName)
              : undefined
          }
          onDismiss={() => {
            dismissDraftRead(storageKey);
            setDialogDismissed(true);
          }}
        />
      </ThemeProvider>
    </>
  );
}

/**
 * Initialise the editor from an unpublished draft or the live notebook,
 * then manage autosave, publishing and conflict resolution for this session.
 */
function DesignerEditor({
  stored,
  draftReadFailed = false,
  theme,
  notebook,
  designerMode = 'project',
  exportBaseName,
  existingRecordCount,
  onClose,
  debug = false,
  loadingDuration = 1000,
  animationDuration = 300,
  animationScale = 0.95,
  feedbackToken,
  userId,
  resourceKind,
  resourceId,
  publishNotebook,
  liveUiSpecHash,
  refreshLiveDesign,
}: DesignerWidgetProps & {
  stored?: DesignerDraftRecord;
  /** The indexed read failed. `stored` is a backup copy when one could be read. */
  draftReadFailed?: boolean;
  theme: DesignerTheme;
}) {
  const storageBlocked = draftReadFailed && !stored;
  const identity =
    userId && resourceKind && resourceId
      ? {userId, resourceKind, resourceId}
      : undefined;
  const notebookIdentity = identity
    ? `${identity.userId}:${identity.resourceKind}:${identity.resourceId}`
    : (notebook?.metadata?.custom?.project_id ?? '__none__');

  const identityKeyRef = useRef(notebookIdentity);
  const serverNotebookRef = useRef(notebook);
  const liveHashRef = useRef(liveUiSpecHash);
  if (identityKeyRef.current !== notebookIdentity) {
    identityKeyRef.current = notebookIdentity;
    serverNotebookRef.current = notebook;
    liveHashRef.current = liveUiSpecHash;
  } else if (!liveHashRef.current && liveUiSpecHash) {
    liveHashRef.current = liveUiSpecHash;
  }

  const [loadLiveForIdentity, setLoadLiveForIdentity] = useState<string | null>(
    null
  );
  const [liveSnapshotVersion, setLiveSnapshotVersion] = useState(0);
  const [staleAckForIdentity, setStaleAckForIdentity] = useState<string | null>(
    null
  );
  const forceLive = loadLiveForIdentity === notebookIdentity;
  const staleAcknowledged = staleAckForIdentity === notebookIdentity;

  const session = useMemo(() => {
    const resolved = resolveDesignerSessionNotebook({
      stored: forceLive ? undefined : stored,
      serverNotebook: serverNotebookRef.current,
      mode: designerMode,
      liveUiSpecHash: liveHashRef.current,
    });
    return {
      notebook: withDesignerIdentifiers(resolved.notebook),
      published: resolved.published,
      isStale: forceLive ? false : resolved.isStale,
      publishedHash: resolved.publishedHash,
    };
    // Restore once per host resource; `liveSnapshotVersion` reloads after a
    // switch-to-latest refetch. Do not re-run on a same-session host refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notebookIdentity, designerMode, forceLive, liveSnapshotVersion]);

  const processedNotebook = session.notebook;

  const [store, setStore] = useState(() =>
    createDesignerStore(processedNotebook, debug, designerMode)
  );

  useEffect(() => {
    setStore(createDesignerStore(processedNotebook, debug, designerMode));
  }, [notebookIdentity, debug, designerMode, forceLive, liveSnapshotVersion]);

  const originalFieldIdentifiers = useMemo(
    () =>
      new Set(
        Object.values(store.getState().notebook.uiSpec.present.fields)
          .map(field => field.designerIdentifier)
          .filter((id): id is string => Boolean(id))
      ),
    [store]
  );

  const editingContextValue = useMemo(
    () => ({existingRecordCount, originalFieldIdentifiers}),
    [existingRecordCount, originalFieldIdentifiers]
  );

  const draftSession = useDesignerDraftSession({
    store,
    identity,
    initialPublished: session.published,
    publishedHash: session.publishedHash,
    initialError: draftReadFailed ? DRAFT_READ_ERROR : undefined,
    blockStorageWrites: storageBlocked,
  });

  const [loading, setLoading] = useState(true);
  const [animateIn, setAnimateIn] = useState(false);
  const [animateOut, setAnimateOut] = useState(false);
  const [closeDialogOpen, setCloseDialogOpen] = useState(false);
  const [publishDialogOpen, setPublishDialogOpen] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [conflictOpen, setConflictOpen] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setLoading(false);
      window.setTimeout(() => setAnimateIn(true), 50);
    }, loadingDuration);
    return () => window.clearTimeout(timer);
  }, [loadingDuration]);

  const doClose = useCallback(
    (file: File | undefined) => onClose(file),
    [onClose]
  );

  const closeOverlay = useCallback(
    (file: File | undefined) => {
      setCloseDialogOpen(false);
      setPublishDialogOpen(false);
      setAnimateOut(true);
      setAnimateIn(false);
      window.setTimeout(() => doClose(file), animationDuration);
    },
    [animationDuration, doClose]
  );

  const unpublishedOrWriting =
    draftSession.isUnpublished ||
    draftSession.isDebouncePending ||
    draftSession.isDraftWriteInFlight;

  const requestClose = useCallback(() => {
    if (storageBlocked) {
      closeOverlay(undefined);
      return;
    }
    if (unpublishedOrWriting) {
      setCloseDialogOpen(true);
      return;
    }
    closeOverlay(undefined);
  }, [closeOverlay, storageBlocked, unpublishedOrWriting]);

  /** Close only after the current edits have been saved successfully. */
  const handleCloseKeepDraft = useCallback(async () => {
    if ((await draftSession.persistDraftNow()).ok) closeOverlay(undefined);
    else setCloseDialogOpen(false);
  }, [closeOverlay, draftSession]);

  /** Keep the editor open if deleting the local draft fails. */
  const handleDiscardDraft = useCallback(async () => {
    if ((await draftSession.discardDraft()).ok) closeOverlay(undefined);
    else setCloseDialogOpen(false);
  }, [closeOverlay, draftSession]);

  const handleWorkOnMyVersion = useCallback(() => {
    setStaleAckForIdentity(notebookIdentity);
  }, [notebookIdentity]);

  const handleDiscardStaleAndLoadLive = useCallback(async () => {
    setConflictOpen(false);
    if (!(await draftSession.discardDraft()).ok) return;
    if (refreshLiveDesign) {
      try {
        const fresh = await refreshLiveDesign();
        if (fresh?.notebook) {
          serverNotebookRef.current = fresh.notebook;
        }
        if (fresh?.liveUiSpecHash) {
          liveHashRef.current = fresh.liveUiSpecHash;
        }
      } catch {
        // Keep the snapshot pinned when the overlay opened.
      }
    }
    setLoadLiveForIdentity(notebookIdentity);
    setStaleAckForIdentity(notebookIdentity);
    setLiveSnapshotVersion(version => version + 1);
  }, [draftSession, notebookIdentity, refreshLiveDesign]);

  const handleDownloadDraftBackup = useCallback(() => {
    downloadNotebookJson(draftSession.exportPresentNotebook(), exportBaseName);
  }, [draftSession, exportBaseName]);

  const handlePublishRequest = useCallback(() => {
    if (!draftSession.isUnpublished) {
      return;
    }
    setPublishDialogOpen(true);
  }, [draftSession.isUnpublished]);

  const handlePublishConfirm = useCallback(async () => {
    const exported = draftSession.exportPresentNotebook();
    if (!publishNotebook) {
      setPublishDialogOpen(false);
      return;
    }
    setPublishing(true);
    try {
      const file = notebookJsonFile(exported, exportBaseName);
      const result = await publishNotebook(file, {
        ifMatch: draftSession.publishedHash,
      });
      await draftSession.markPublished(
        exported,
        uiSpecHashFromPublishResult(result)
      );
      setPublishDialogOpen(false);
      setConflictOpen(false);
    } catch (error) {
      if (error instanceof DesignerUiSpecConflictError) {
        setPublishDialogOpen(false);
        setConflictOpen(true);
        return;
      }
      // Host toast (Download JSON) already ran; keep the overlay and draft.
    } finally {
      setPublishing(false);
    }
  }, [draftSession, exportBaseName, publishNotebook]);

  const handleOverwriteLiveDesign = useCallback(async () => {
    const exported = draftSession.exportPresentNotebook();
    if (!publishNotebook) {
      setConflictOpen(false);
      return;
    }
    setPublishing(true);
    try {
      const result = await publishNotebook(
        notebookJsonFile(exported, exportBaseName)
      );
      await draftSession.markPublished(
        exported,
        uiSpecHashFromPublishResult(result)
      );
      setConflictOpen(false);
    } catch {
      // Host toast already ran; keep the overlay and draft.
    } finally {
      setPublishing(false);
    }
  }, [draftSession, exportBaseName, publishNotebook]);

  useEffect(() => {
    if (!unpublishedOrWriting) {
      return;
    }
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = ''; // Required for Chrome to show the prompt
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [unpublishedOrWriting]);

  const designerActions = useMemo(
    () => ({
      onPublish: handlePublishRequest,
      publishDisabled: !draftSession.isUnpublished || publishing,
      draftStatus: draftSession.status,
      draftErrorMessage: draftSession.errorMessage,
      onDownloadDraftJson: handleDownloadDraftBackup,
    }),
    [
      draftSession.errorMessage,
      draftSession.isUnpublished,
      draftSession.status,
      handleDownloadDraftBackup,
      handlePublishRequest,
      publishing,
    ]
  );

  const routes: RouteObject[] = useMemo(
    () => [
      {
        path: '/',
        element: <NotebookEditor />,
        children: [
          {index: true, element: <Navigate to="/design/0" replace />},
          {path: 'info', element: <InfoPanel />},
          {path: 'setup', element: <SetupFormPanel />},
          {path: 'design/*', element: <DesignPanel />},
        ],
      },
    ],
    []
  );

  const memoryRouterInstance = useMemo(
    () => createMemoryRouter(routes, {initialEntries: ['/design/0']}),
    [notebookIdentity, routes, liveSnapshotVersion]
  );

  if (loading) {
    return (
      <Box
        sx={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          height: '100%',
          width: '100%',
        }}
      >
        <Typography variant="h4" sx={{mb: 2, fontWeight: 'bold'}}>
          {config.notebookNameCapitalized} Editor
        </Typography>
        <CircularProgress sx={{color: '#669911'}} />
      </Box>
    );
  }

  const isVisible = animateIn && !animateOut;

  return (
    <ReduxProvider store={store}>
      <DesignerActionsProvider value={designerActions}>
        <DesignerEditingProvider value={editingContextValue}>
          <ThemeProvider theme={theme}>
            <ScopedCssBaseline />
            <Box
              data-testid="web-designer-shell"
              data-published-hash={draftSession.publishedHash ?? ''}
              sx={{
                opacity: isVisible ? 1 : 0,
                transform: isVisible ? 'scale(1)' : `scale(${animationScale})`,
                transition: `opacity ${animationDuration}ms ease, transform ${animationDuration}ms ease`,
                display: 'flex',
                flexDirection: 'column',
                height: '100%',
              }}
            >
              <AppBar position="static" color="default" elevation={1}>
                <Toolbar sx={{justifyContent: 'space-between', gap: 2}}>
                  <Typography variant="h6" sx={{fontWeight: 'bold'}}>
                    {config.notebookNameCapitalized} Editor
                  </Typography>
                  <Box sx={{display: 'flex', alignItems: 'center', gap: 1}}>
                    {feedbackToken && (
                      <FeedbackButton
                        source="designer"
                        token={feedbackToken}
                        testId="web-designer-feedback-button"
                        component={() => {
                          const location = memoryRouterInstance.state.location;
                          return `${location.pathname}${location.search}${location.hash}`;
                        }}
                      />
                    )}
                    <Button
                      aria-label="close designer"
                      data-testid="web-designer-close-button"
                      onClick={requestClose}
                      size="medium"
                      endIcon={<CloseRoundedIcon fontSize="medium" />}
                      sx={designerOverlayCloseButtonSx}
                    >
                      Close
                    </Button>
                  </Box>
                </Toolbar>
              </AppBar>

              {session.isStale && staleAcknowledged && !forceLive ? (
                <Alert
                  severity="warning"
                  data-testid="web-designer-stale-draft-banner"
                  sx={{borderRadius: 0}}
                >
                  You are working on a stale draft. Saving will overwrite the
                  latest version.
                </Alert>
              ) : null}

              <DesignerStaleDraftDialog
                open={
                  !loading &&
                  session.isStale &&
                  !staleAcknowledged &&
                  !forceLive
                }
                animationDuration={animationDuration}
                onDismiss={handleCloseKeepDraft}
                onSwitchToLatest={handleDiscardStaleAndLoadLive}
                onWorkOnMyVersion={handleWorkOnMyVersion}
                onDownloadBackup={handleDownloadDraftBackup}
              />

              <DesignerCloseDraftDialog
                open={closeDialogOpen}
                animationDuration={animationDuration}
                onPublishNow={() => {
                  setCloseDialogOpen(false);
                  handlePublishRequest();
                }}
                onKeepEditing={() => setCloseDialogOpen(false)}
                onCloseKeepDraft={handleCloseKeepDraft}
                onDiscardDraft={handleDiscardDraft}
              />

              <DesignerPublishDialog
                open={publishDialogOpen}
                mode={designerMode}
                busy={publishing}
                animationDuration={animationDuration}
                existingRecordCount={existingRecordCount}
                stale={session.isStale}
                onCancel={() => setPublishDialogOpen(false)}
                onConfirm={() => {
                  void handlePublishConfirm();
                }}
              />

              <DesignerPublishConflictDialog
                open={conflictOpen}
                busy={publishing}
                animationDuration={animationDuration}
                onDismiss={() => setConflictOpen(false)}
                onSwitchToLatest={handleDiscardStaleAndLoadLive}
                onForcePublish={() => {
                  void handleOverwriteLiveDesign();
                }}
                onDownloadBackup={handleDownloadDraftBackup}
              />

              <Box sx={{flexGrow: 1, minHeight: 0, overflow: 'auto'}}>
                <RouterProvider router={memoryRouterInstance} />
              </Box>
            </Box>
          </ThemeProvider>
        </DesignerEditingProvider>
      </DesignerActionsProvider>
    </ReduxProvider>
  );
}
