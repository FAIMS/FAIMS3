// SPDX-License-Identifier: Apache-2.0

/*
 * Description:
 *   Preview, rename, and delete a downloaded offline map.
 */

import {INPUT_LIMITS} from '@faims3/data-model';
import {
  extent3857ToOfflineMapRegion,
  formatOfflineMapSizeBytes,
  OFFLINE_MAP_DOWNLOAD_ACTIVITY,
  type OfflineMapDownloadActivity,
  OfflineMapRegionEditor,
  ProgressBar,
  STATIC_MAP_LAYER_PREVIEW_HEIGHT,
  StoredTileSet,
  tileSetDisplayName,
  tileSetDownloadProgress,
  VectorTileStore,
} from '@faims3/forms';
import DeleteIcon from '@mui/icons-material/Delete';
import EditIcon from '@mui/icons-material/Edit';
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import {useEffect, useMemo, useReducer, useState} from 'react';
import {useNavigate, useParams} from 'react-router-dom';
import {getMapConfig} from '../../../buildconfig';
import * as ROUTES from '../../../constants/routes';
import {useNotification} from '../../../context/popup';
import BackButton from '../ui/BackButton';
import {ListingPage, ListingPageHeader} from '../ui/listing-page';

export function EditOfflineMap() {
  const navigate = useNavigate();
  const {showError} = useNotification();
  const {offlineMapId} = useParams<{offlineMapId: string}>();
  const [tileSet, setTileSet] = useState<StoredTileSet | null>(null);
  // Failed cleanup can leave committed tiles that emitted no progress event.
  const [reloadKey, reloadTileSet] = useReducer((key: number) => key + 1, 0);
  const [isDownloading, setIsDownloading] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  // Only the live counters change per tile. Keep the preview and rename draft stable.
  const [liveProgress, setLiveProgress] = useState<{
    // Downloaded bytes.
    size: number;
    // Fraction of expected tiles stored.
    progress: number;
  }>();
  // Whether the offline map is still loading.
  const [loading, setLoading] = useState(true);
  // Error message shown on the page.
  const [message, setMessage] = useState('');
  // Whether the rename dialog is open.
  const [renameOpen, setRenameOpen] = useState(false);
  // Current value of the rename input.
  const [renameValue, setRenameValue] = useState('');
  // Whether the rename operation is in progress.
  const [renaming, setRenaming] = useState(false);
  // Whether the delete confirmation dialog is open.
  const [deleteOpen, setDeleteOpen] = useState(false);
  // Whether the delete operation is in progress.
  const [deleting, setDeleting] = useState(false);

  // Offline downloads are vector-only, matching the existing download flow.
  const mapConfig = useMemo(() => {
    const {satelliteSource: _satellite, ...vectorOnly} = getMapConfig();
    return vectorOnly;
  }, []);

  const tileStore = useMemo(() => new VectorTileStore(mapConfig), [mapConfig]);

  useEffect(() => {
    let active = true;
    setLiveProgress(undefined);
    setCancelling(false);
    setIsDownloading(
      Boolean(offlineMapId && tileStore.isDownloadTileSetActive(offlineMapId))
    );

    /** Track only this map, including writes that finish during the initial read. */
    const handleProgress = (event: Event) => {
      const updated = (event as CustomEvent<StoredTileSet>).detail;
      if (updated?.setName !== offlineMapId) return;
      setLiveProgress({
        size: updated.size,
        progress: tileSetDownloadProgress(updated) ?? 0,
      });
    };

    /** Unlock editing only after all pending writes and cleanup have settled. */
    const handleActivity = (event: Event) => {
      const {setName, state} = (
        event as CustomEvent<OfflineMapDownloadActivity>
      ).detail;
      if (setName !== offlineMapId) return;
      setIsDownloading(state === 'started');
      if (state === 'started') {
        setMessage('');
        setLiveProgress(undefined);
      } else if (state === 'cancelled') {
        navigate(ROUTES.OFFLINE_MAP_REGIONS, {replace: true});
      } else if (state === 'failed') {
        setMessage('Download failed. The offline map may be incomplete.');
      }
    };

    const loadTileSet = async () => {
      setLoading(true);
      setTileSet(null);
      setMessage('');

      if (!offlineMapId) {
        setMessage('Offline map could not be identified');
        setLoading(false);
        console.error(
          '[Offline map edit] Offline map id is missing from route params'
        );
        return;
      }

      try {
        await tileStore.tileStore.initDB();
        const tileSet = await tileStore.getTileSet(offlineMapId);

        if (!active) {
          return;
        }

        if (!tileSet) {
          setMessage('Offline map not found');
          return;
        }

        setTileSet(tileSet);
      } catch (loadError) {
        if (active) {
          setMessage(
            loadError instanceof Error
              ? loadError.message
              : 'Could not load offline map'
          );
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    };

    addEventListener('offline-map-download', handleProgress);
    addEventListener(OFFLINE_MAP_DOWNLOAD_ACTIVITY, handleActivity);
    void loadTileSet();

    return () => {
      active = false;
      removeEventListener('offline-map-download', handleProgress);
      removeEventListener(OFFLINE_MAP_DOWNLOAD_ACTIVITY, handleActivity);
    };
  }, [offlineMapId, tileStore, navigate, reloadKey]);

  /** Cancel only user-created maps. Project downloads have their own controls. */
  const handleCancelDownload = async () => {
    if (!offlineMapId || tileSet?.projectId || cancelling) return;
    setCancelling(true);
    setMessage('');
    try {
      const cancelled = await tileStore.cancelDownloadTileSet(offlineMapId);
      if (!cancelled) {
        showError(
          'Could not cancel download. The download is no longer active.'
        );
        reloadTileSet();
      }
    } catch (error) {
      showError(
        error instanceof Error && error.message
          ? error.message
          : 'Could not cancel download'
      );
      reloadTileSet();
    } finally {
      setCancelling(false);
    }
  };

  const editingDisabled = isDownloading || cancelling || deleting || renaming;

  const handleRename = async () => {
    if (!offlineMapId || editingDisabled || !renameValue.trim()) {
      return;
    }

    setRenaming(true);
    setMessage('');
    try {
      const updated = await tileStore.renameTileSet(
        offlineMapId,
        renameValue.trim()
      );
      setTileSet(updated);
      setRenameOpen(false);
    } catch (renameError) {
      setMessage(
        renameError instanceof Error
          ? renameError.message
          : 'Could not rename offline map'
      );
    } finally {
      setRenaming(false);
    }
  };

  const handleDelete = async () => {
    if (!offlineMapId || editingDisabled) {
      return;
    }

    setDeleting(true);
    setMessage('');
    try {
      await tileStore.removeTileSet(offlineMapId);
      navigate(ROUTES.OFFLINE_MAP_REGIONS);
    } catch (deleteError) {
      showError(
        deleteError instanceof Error && deleteError.message
          ? deleteError.message
          : 'Could not delete offline map'
      );
      reloadTileSet();
    } finally {
      setDeleting(false);
      setDeleteOpen(false);
    }
  };

  // Refitting the preview on every progress event interrupts map rendering.
  const preview = useMemo(
    () =>
      tileSet && (
        <OfflineMapRegionEditor
          config={mapConfig}
          region={
            tileSet.offlineMapRegion ??
            extent3857ToOfflineMapRegion(tileSet.extent)
          }
          onRegionChange={() => {}}
          readOnly
          showRegionStatus={false}
          showMapControls={false}
          mapHeight={STATIC_MAP_LAYER_PREVIEW_HEIGHT}
          mapComponentProps={{
            autoFlyToCurrentLocation: false,
            lockNavigation: true,
          }}
        />
      ),
    [mapConfig, tileSet]
  );

  if (loading) {
    return (
      <Box sx={{mx: 'auto', width: '100%', px: 2, py: 3}}>
        <Typography>Loading offline map…</Typography>
      </Box>
    );
  }

  if (!tileSet) {
    return (
      <Box sx={{mx: 'auto', width: '100%', px: 2, py: 3}}>
        <Stack spacing={2}>
          <BackButton link={ROUTES.OFFLINE_MAP_REGIONS} />
          <Alert severity="error">{message || 'Offline map not found'}</Alert>
        </Stack>
      </Box>
    );
  }

  const progress =
    liveProgress?.progress ?? tileSetDownloadProgress(tileSet) ?? 0;

  return (
    <ListingPage>
      <Stack spacing={2}>
        <ListingPageHeader
          backLink={ROUTES.OFFLINE_MAP_REGIONS}
          title="Edit offline map"
        />

        <Typography
          variant="h5"
          sx={{
            overflowWrap: 'anywhere',
            whiteSpace: 'normal',
            fontWeight: 'bold',
          }}
        >
          {tileSetDisplayName(tileSet)}
        </Typography>

        <Stack direction="row" spacing={4}>
          <Box>
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{fontWeight: 'bold'}}
            >
              Size
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {formatOfflineMapSizeBytes(liveProgress?.size ?? tileSet.size)}
            </Typography>
          </Box>
          <Box>
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{fontWeight: 'bold'}}
            >
              Created on
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {tileSet.created.toLocaleDateString()}
            </Typography>
          </Box>
        </Stack>

        {isDownloading && <ProgressBar completion={progress} />}
        {isDownloading && !tileSet.projectId && (
          <Button
            variant="outlined"
            color="inherit"
            onClick={handleCancelDownload}
            disabled={cancelling}
          >
            {cancelling ? 'Cancelling…' : 'Cancel download'}
          </Button>
        )}
        {!isDownloading && progress < 1 && !message && (
          <Alert severity="warning">Download incomplete</Alert>
        )}

        <Stack direction="row" spacing={1}>
          <Button
            variant="contained"
            size="small"
            disabled={editingDisabled}
            endIcon={<EditIcon />}
            onClick={() => {
              setRenameValue(tileSetDisplayName(tileSet));
              setRenameOpen(true);
            }}
          >
            Rename
          </Button>
          <Button
            variant="contained"
            size="small"
            color="error"
            disabled={editingDisabled}
            endIcon={<DeleteIcon />}
            onClick={() => setDeleteOpen(true)}
          >
            Delete
          </Button>
        </Stack>

        {message && <Alert severity="error">{message}</Alert>}

        {preview}
      </Stack>

      {/* Dialog - Rename map name / label */}
      <Dialog
        open={renameOpen}
        onClose={() => !renaming && setRenameOpen(false)}
      >
        <DialogTitle>Rename offline map</DialogTitle>
        <DialogContent sx={{pt: '12px !important'}}>
          <TextField
            autoFocus
            fullWidth
            label="New map name"
            value={renameValue}
            onChange={event => setRenameValue(event.target.value)}
            slotProps={{
              htmlInput: {maxLength: INPUT_LIMITS.RESOURCE_NAME_MAX_LENGTH},
            }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRenameOpen(false)} disabled={renaming}>
            Cancel
          </Button>
          <Button
            variant="contained"
            onClick={handleRename}
            disabled={!renameValue.trim() || editingDisabled}
          >
            {renaming ? 'Renaming…' : 'Rename'}
          </Button>
        </DialogActions>
      </Dialog>
      {/* Dialog - Delete current map */}
      <Dialog
        open={deleteOpen}
        onClose={() => !deleting && setDeleteOpen(false)}
      >
        <DialogTitle>Delete offline map</DialogTitle>
        <DialogContent>
          <Typography variant="body2">
            This will remove <strong>{tileSetDisplayName(tileSet)}</strong> and
            its downloaded tiles from this device.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteOpen(false)} disabled={deleting}>
            Cancel
          </Button>
          <Button
            variant="contained"
            color="error"
            onClick={handleDelete}
            disabled={editingDisabled}
          >
            {deleting ? 'Deleting…' : 'Delete'}
          </Button>
        </DialogActions>
      </Dialog>
    </ListingPage>
  );
}
