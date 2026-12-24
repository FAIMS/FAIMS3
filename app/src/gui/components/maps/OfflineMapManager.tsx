// SPDX-License-Identifier: Apache-2.0

/*
 * Description:
 *   Manage downloaded offline maps.
 */

import {
  deriveTileSetDownloadStatus,
  formatOfflineMapSizeBytes,
  OFFLINE_MAP_DOWNLOAD_ACTIVITY,
  ProgressBar,
  tileSetDisplayName,
  VectorTileStore,
  type StoredTileSet,
} from '@faims3/forms';
import {ArrowForwardIos} from '@mui/icons-material';
import AddIcon from '@mui/icons-material/Add';
import {Alert, Box, Button, Stack, Typography} from '@mui/material';
import {useCallback, useEffect, useMemo, useState} from 'react';
import {useNavigate} from 'react-router-dom';
import {getMapConfig} from '../../../buildconfig';
import * as ROUTES from '../../../constants/routes';
import {ListingPage, ListingPageHeader} from '../ui/listing-page';
import {listingTitleSx, OutlinedListingCard} from '../ui/outlined-listing-card';

/**
 * Offline map management screen.
 *
 * Displays all downloaded offline maps and provides navigation for creating
 * a new download or managing an existing map.
 *
 * The empty and populated designs are two states of this same page.
 */
export const OfflineMapManager = () => {
  const navigate = useNavigate();

  const [tileSets, setTileSets] = useState<StoredTileSet[]>([]);
  // Error message shown on the page.
  const [message, setMessage] = useState('');

  // Offline downloads are vector-only, matching the existing download flow.
  const mapConfig = useMemo(() => {
    const {satelliteSource: _satellite, ...vectorOnly} = getMapConfig();
    return vectorOnly;
  }, []);

  const tileStore = useMemo(() => new VectorTileStore(mapConfig), [mapConfig]);

  // Refresh the downloaded map list from IndexedDB.
  const updateTileSets = useCallback(async () => {
    const sets = await tileStore.getTileSets();
    setTileSets(sets ?? []);
  }, [tileStore]);

  /**
   * Initialise the tile database and keep the list in sync with download
   * progress/completion events.
   */
  useEffect(() => {
    let active = true;

    const initialise = async () => {
      try {
        await tileStore.tileStore.initDB();
        await tileStore.createBaselineTileSet();

        if (active) {
          await updateTileSets();
        }
      } catch (error) {
        if (active) {
          setMessage(
            error instanceof Error
              ? error.message
              : 'Could not load downloaded maps'
          );
        }
      }
    };

    void initialise();

    const handleOfflineMapUpdate = () => {
      void updateTileSets();
    };

    // when something happens, get the new tileSets
    addEventListener('offline-map-download', handleOfflineMapUpdate);
    addEventListener(OFFLINE_MAP_DOWNLOAD_ACTIVITY, handleOfflineMapUpdate);
    // clean up when we go
    return () => {
      active = false;
      removeEventListener('offline-map-download', handleOfflineMapUpdate);
      removeEventListener(
        OFFLINE_MAP_DOWNLOAD_ACTIVITY,
        handleOfflineMapUpdate
      );
    };
  }, [tileStore, updateTileSets]);

  // Open the edit/details page for an existing map.
  // `setName` is used as the internal offline map id
  const openMap = (offlineMapId: string) => {
    navigate(ROUTES.getOfflineMapEditRoute({offlineMapId}));
  };

  return (
    <ListingPage>
      <Stack direction="column" spacing={3}>
        <ListingPageHeader backLink={ROUTES.OFFLINE_MAPS} title="Map regions" />

        <Typography variant="body2" color="text.secondary">
          All maps you have downloaded for offline use will appear here.
        </Typography>

        {/* Show loading error. */}
        {message && <Alert severity="error">{message}</Alert>}

        <Stack direction="column">
          {tileSets.length === 0 ? (
            <Stack spacing={1}>
              <Typography variant="h5">Downloaded maps</Typography>

              <Typography variant="body2" color="text.secondary">
                You currently have no maps downloaded.
              </Typography>

              <Button
                fullWidth
                variant="contained"
                endIcon={<AddIcon />}
                onClick={() => navigate(ROUTES.OFFLINE_MAP_NEW)}
              >
                Download new map region
              </Button>
            </Stack>
          ) : (
            <Stack spacing={1}>
              <Stack
                direction="row"
                spacing={2}
                sx={{
                  justifyContent: 'space-between',
                  alignItems: 'center',
                }}
              >
                <Typography variant="h5">Downloaded maps</Typography>

                <Button
                  variant="contained"
                  endIcon={<AddIcon />}
                  onClick={() => navigate(ROUTES.OFFLINE_MAP_NEW)}
                >
                  New download
                </Button>
              </Stack>

              <Stack spacing={1}>
                {tileSets.map(tileSet => {
                  const status = deriveTileSetDownloadStatus(
                    tileSet,
                    tileStore.isDownloadTileSetActive(tileSet.setName)
                  );

                  return (
                    <OutlinedListingCard
                      key={tileSet.setName}
                      onClick={() => openMap(tileSet.setName)}
                      trailing={<ArrowForwardIos color="action" />}
                    >
                      <Typography variant="h5" sx={listingTitleSx}>
                        {tileSetDisplayName(tileSet)}
                      </Typography>

                      <Typography variant="body2" color="text.secondary">
                        Size: {formatOfflineMapSizeBytes(tileSet.size)}
                      </Typography>

                      <Typography variant="body2" color="text.secondary">
                        {status.state === 'downloaded'
                          ? 'Downloaded on'
                          : 'Created on'}
                        : {tileSet.created.toLocaleDateString()}
                      </Typography>

                      {status.state === 'incomplete' && (
                        <Typography variant="body2" color="warning.main">
                          Download incomplete
                        </Typography>
                      )}
                      {status.state === 'downloading' && (
                        <Box sx={{mt: 1}}>
                          <ProgressBar completion={status.progress} />
                        </Box>
                      )}
                    </OutlinedListingCard>
                  );
                })}
              </Stack>
            </Stack>
          )}
        </Stack>
      </Stack>
    </ListingPage>
  );
};
