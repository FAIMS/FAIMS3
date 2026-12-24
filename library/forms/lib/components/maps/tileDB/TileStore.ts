// SPDX-License-Identifier: Apache-2.0

/*
 * Description:
 *   Implements a tile source for Open Street Map tiles that can cache
 * tiles locally.
 */

import {applyStyle} from 'ol-mapbox-style';
import {containsExtent, Extent} from 'ol/extent';
import Feature, {FeatureLike} from 'ol/Feature';
import MVT from 'ol/format/MVT';
import {Geometry} from 'ol/geom';
import ImageTile from 'ol/ImageTile';
import TileLayer from 'ol/layer/Tile';
import VectorTileLayer from 'ol/layer/VectorTile';
import {XYZ} from 'ol/source';
import {LoaderOptions} from 'ol/source/DataTile';
import ImageTileSource from 'ol/source/ImageTile';
import OSM, {ATTRIBUTION} from 'ol/source/OSM';
import VectorTileSource from 'ol/source/VectorTile';
import Tile from 'ol/Tile';
import TileState from 'ol/TileState';
import {TileCoord} from 'ol/tilecoord';
import type TileRange from 'ol/TileRange';
import VectorTile from 'ol/VectorTile';
import {IDBObjectStore} from '../IDBObjectStore';
import {
  handleTileDbUpgrade,
  TILE_DB_MIGRATION_STORE,
  TILE_DB_TARGET_VERSIONS,
  TileDbMigrationError,
  TileDbMigrationState,
} from '../migrations';
import {bindVectorTileBackgroundToLayerOpacity} from '../baseMapLayers';
import {getMapStylesheet} from '../styles';
import {InitTileDbResult} from './tileStoreUtils';
import {MapConfig} from '../types';
import {StoredTile, StoredTileSet} from './types';
import {deleteDatabase, requestAsPromise} from '../IDBUtils';
import {
  TILE_LOAD_CONTROLLER,
  TILE_LOAD_GATE,
  createTileLoadController,
  setSatelliteTileLoadPriority,
  TileLoadPausedError,
  type TileLoadController,
} from '../tileLoadControl';

// When downloading maps we start at this zoom level
const START_ZOOM = 2;
// the highest zoom level we will download
const MAX_ZOOM = 14;

/** Yield download batches without allocating every coordinate up front. */
function* tileBatches(ranges: {z: number; range: TileRange}[]) {
  const batchSize = 10;
  let batch: TileCoord[] = [];
  for (const {z, range} of ranges) {
    for (let x = range.minX; x <= range.maxX; x++) {
      for (let y = range.minY; y <= range.maxY; y++) {
        batch.push([z, x, y]);
        if (batch.length === batchSize) {
          yield batch;
          batch = [];
        }
      }
    }
  }
  if (batch.length) yield batch;
}

// Table of map tile sources for raster and vector tiles
// based on configuration settings we select which of these to use
//
interface TileSourceConfig {
  url: string;
  minZoom?: number;
  maxZoom?: number;
}

const TILE_URL_MAP: {
  [key: string]: {vector?: TileSourceConfig; satellite?: TileSourceConfig};
} = {
  osm: {
    vector: {
      url: 'https://tile.openstreetmap.org/data/{z}/{x}/{y}.pbf',
      minZoom: 0,
      maxZoom: 19,
    },
  },
  maptiler: {
    // Requires VITE_MAP_SOURCE_KEY env variable
    vector: {
      url: 'https://api.maptiler.com/tiles/v3/{z}/{x}/{y}.pbf?key={key}',
      minZoom: 0,
      maxZoom: 22,
    },
    // Requires VITE_MAP_SOURCE_KEY env variable
    satellite: {
      url: 'https://api.maptiler.com/maps/satellite/{z}/{x}/{y}.jpg?key={key}',
      minZoom: 0,
      maxZoom: 19,
    },
  },
  esri: {
    // NOTE: this should only be used by licensed users - proceed with caution
    satellite: {
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      minZoom: 0,
      maxZoom: 19,
    },
  },
};

// MapTileDatabase - a singleton class holding the tile database references
// manages creation of the IndexedDB database and object stores.  Used by TileStoreBase
// to access the stored tiles and tile-sets.
// We initialise this at the start of the app lifecycle to be sure that it will
// be available by the time the user arrives on a map page.
class MapTileDatabase {
  static #instance: MapTileDatabase;
  // The database is a static member of this class, there is only
  // one connection to the DB in the app
  static DB_NAME = 'tiles_db';
  static db: IDBDatabase;
  // references to the individual object stores within the database
  tileDB!: IDBObjectStore<StoredTile>;
  tileSetDB!: IDBObjectStore<StoredTileSet>;
  migrationDB!: IDBObjectStore<TileDbMigrationState>;

  constructor() {}

  static getInstance(): MapTileDatabase {
    if (!MapTileDatabase.#instance) {
      MapTileDatabase.#instance = new MapTileDatabase();
    }
    return MapTileDatabase.#instance;
  }

  /** Commit tile ownership and the corresponding map record together. */
  async write<T>(update: (tx: IDBTransaction) => Promise<T>): Promise<T> {
    const tx = MapTileDatabase.db.transaction(
      ['tiles', 'tileSets'],
      'readwrite'
    );
    const committed = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error('Tile update aborted'));
    });
    try {
      const result = await update(tx);
      await committed;
      return result;
    } catch (error) {
      // A failed request may already have aborted the transaction.
      try {
        tx.abort();
      } catch {
        // Already settled.
      }
      await committed.catch(() => {});
      throw error;
    }
  }

  /** Read the current map within the transaction that will update it. */
  async requireTileSet(
    tx: IDBTransaction,
    setName: string
  ): Promise<StoredTileSet> {
    const tileSet: StoredTileSet | undefined = await requestAsPromise(
      tx.objectStore('tileSets').get([setName])
    );
    if (!tileSet) throw new Error(`Offline map '${setName}' does not exist`);
    return tileSet;
  }

  // Initialise the database and object-store wrappers.
  // Clients can await this to ensure the offline-map database is ready.
  async initDB(): Promise<InitTileDbResult> {
    try {
      await this.openDatabase();
      return {
        databaseReset: false,
      };
    } catch (error) {
      // Only reset the offline-map database when migration specifically failed.
      // Other IndexedDB errors are surfaced without wiping cached data
      if (!(error instanceof TileDbMigrationError)) throw error;

      console.warn(
        '[tiles_db] Migration failed; resetting offline map database'
      );
      await this.resetDatabase();

      return {
        databaseReset: true,
      };
    }
  }

  // Open the offline map database and run any required upgrade migrations.
  private openDatabase({
    // Recreate the object store wrappers for the newly opened connection.
    updateReference = false,
  }: {
    updateReference?: boolean;
  } = {}): Promise<void> {
    return new Promise((resolve, reject) => {
      // Open the tile database at the current application database version.
      // Increasing the version triggers onupgradeneeded so migrations can run.
      const request = indexedDB.open(
        MapTileDatabase.DB_NAME,
        TILE_DB_TARGET_VERSIONS
      );

      request.onerror = () => reject(request.error);
      // fired on every run, call makeDatabases to initialise this object
      request.onsuccess = () => {
        // Create wrappers for the successfully opened database connection.
        this.makeDatabases(request.result);
        resolve();
      };

      // Fired when the database is first created or its version increases.
      // Create required stores and run migrations in the upgrade transaction.
      request.onupgradeneeded = event => {
        const db = request.result;

        // IndexedDB provides one versionchange transaction for the whole upgrade.
        // Schema and data changes must use this transaction so they commit or
        // roll back together.
        const transaction = request.transaction;

        if (!transaction) {
          throw new Error('Tile database upgrade transaction is unavailable');
        }

        this.makeDatabases(db, updateReference);

        if (this.tileDB) this.tileDB.createObjectStore();
        if (this.tileSetDB) this.tileSetDB.createObjectStore();
        if (this.migrationDB) this.migrationDB.createObjectStore();

        // Run migrations inside the active versionchange transaction. If
        // migration or validation fails, the transaction is aborted and this
        // open request fails so initDB() can run the fallback recovery path.
        handleTileDbUpgrade(db, transaction, event.oldVersion, () => {
          reject(new TileDbMigrationError());
        });
      };
    });
  }

  // Make the individual databases (object stores) that will store the individual
  // tile/tileSet records
  private makeDatabases(
    // IndexedDB connection used by the object store wrappers.
    db: IDBDatabase,
    // Recreate wrappers so they reference the new database connection.
    updateReference = false
  ) {
    MapTileDatabase.db = db;
    if (updateReference || !this.tileDB) {
      this.tileDB = new IDBObjectStore<StoredTile>(db, 'tiles', ['url']);
    }
    if (updateReference || !this.tileSetDB)
      this.tileSetDB = new IDBObjectStore<StoredTileSet>(db, 'tileSets', [
        'setName',
      ]);
    if (updateReference || !this.migrationDB) {
      this.migrationDB = new IDBObjectStore<TileDbMigrationState>(
        db,
        TILE_DB_MIGRATION_STORE,
        'id'
      );
    }
  }

  // Reset the offline-map database and reopen it at the current version.
  private async resetDatabase(): Promise<void> {
    // Close the old database connection before deleting the database.
    MapTileDatabase.db?.close();
    // Offline maps are recreatable cached data. Reset the database so the
    // application can continue with a clean current-version database.
    await deleteDatabase(MapTileDatabase.DB_NAME);
    // A newly created database starts directly at the current version,
    // so no historical data migration is required.
    // Recreate the object-store wrappers so they reference the new database.
    await this.openDatabase({updateReference: true});
  }
}

export const initialiseMaps = async (): Promise<InitTileDbResult> => {
  // initialise the tile store used for offline maps
  const database = MapTileDatabase.getInstance();
  return database.initDB();
};

/**
 * class TileStoreBase
 *  Base functionality for the tile cache that implements downloading and storing
 *  map tiles, checking the tile store before hitting the network, and downloading
 *  and storing tiles in bulk for a given region.
 *
 * Used by VectorTileStore and ImageTileStore to implement two kinds of map
 * tile sources.
 */
/**
 * Thrown when {@link TileStoreBase.downloadTileSet} is cancelled via
 * {@link TileStoreBase.requestCancelDownloadTileSet}.
 */
export class OfflineMapDownloadCancelledError extends Error {
  readonly setName: string;

  constructor(setName: string) {
    super(`Offline map download cancelled: ${setName}`);
    this.name = 'OfflineMapDownloadCancelledError';
    this.setName = setName;
  }
}

/** Type guard for cancellation errors raised during tile-set downloads. */
export function isOfflineMapDownloadCancelledError(
  error: unknown
): error is OfflineMapDownloadCancelledError {
  return error instanceof OfflineMapDownloadCancelledError;
}

// The download page and the edit page use separate stores for the same database.
const activeDownloads = new Map<
  string,
  {
    // Abort outstanding network requests as soon as cancellation is requested.
    controller: AbortController;
    // Includes any pending writes and cancellation cleanup.
    promise: Promise<void>;
  }
>();

// Cover the lookup and creation before the baseline enters activeDownloads.
let baselineSetup: Promise<StoredTileSet | undefined> | undefined;

export const OFFLINE_MAP_DOWNLOAD_ACTIVITY = 'offline-map-download-activity';
export type OfflineMapDownloadActivity = {
  // The internal offline map ID.
  setName: string;
  // Progress events still carry the stored tile set.
  state: 'started' | 'completed' | 'cancelled' | 'failed';
};

/** Notify views even when no tile was downloaded or the map was removed. */
function notifyDownloadActivity(detail: OfflineMapDownloadActivity) {
  dispatchEvent(new CustomEvent(OFFLINE_MAP_DOWNLOAD_ACTIVITY, {detail}));
}

abstract class TileStoreBase {
  tileStore: MapTileDatabase;
  config: MapConfig;
  protected readonly satelliteLoads = createTileLoadController();

  constructor(config: MapConfig) {
    this.tileStore = MapTileDatabase.getInstance();
    this.config = config;
  }

  /** Request cancellation of an in-progress {@link downloadTileSet} call. */
  requestCancelDownloadTileSet(setName: string): boolean {
    const active = activeDownloads.get(setName);
    if (!active) {
      return false;
    }
    active.controller.abort();
    return true;
  }

  /** Whether {@link downloadTileSet} is currently running for `setName`. */
  isDownloadTileSetActive(setName: string): boolean {
    return activeDownloads.has(setName);
  }

  /** Wait for the owning store to drain its writes and remove the partial map. */
  async cancelDownloadTileSet(setName: string) {
    const active = activeDownloads.get(setName);
    if (!active) return false;
    this.requestCancelDownloadTileSet(setName);
    try {
      await active.promise;
    } catch (error) {
      if (!isOfflineMapDownloadCancelledError(error)) throw error;
      return true;
    }
    return false;
  }

  /** Protect an active download from edits by any store instance. */
  private assertInactive(setName: string) {
    if (this.isDownloadTileSetActive(setName)) {
      throw new Error('This offline map is still downloading.');
    }
  }

  getVectorZoomRange(): {minZoom: number; maxZoom: number} {
    const config = TILE_URL_MAP[this.config.mapSource]?.vector;
    return {
      minZoom: config?.minZoom ?? 0,
      maxZoom: config?.maxZoom ?? 19,
    };
  }

  getSatelliteZoomRange(): {minZoom: number; maxZoom: number} {
    const source = this.config.satelliteSource;
    if (!source) return {minZoom: 0, maxZoom: 19};

    const config = TILE_URL_MAP[source]?.satellite;
    return {
      minZoom: config?.minZoom ?? 0,
      maxZoom: config?.maxZoom ?? 19,
    };
  }

  /**
   * Check if satellite imagery is available based on config
   */
  hasSatellite(): boolean {
    if (!this.config.satelliteSource) return false;
    return !!TILE_URL_MAP[this.config.satelliteSource]?.['satellite'];
  }

  /**
   * Get a satellite tile layer (raster imagery)
   * Returns undefined if satellite is not configured
   */
  getSatelliteLayer(): TileLayer<XYZ> | undefined {
    if (!this.config.satelliteSource) return undefined;

    const config = TILE_URL_MAP[this.config.satelliteSource]?.satellite;
    if (!config) return undefined;

    let url = config.url;
    // Perform replacement
    if (
      this.config.satelliteSource === 'maptiler' &&
      this.config.mapSourceKey
    ) {
      url = config.url.replace('{key}', this.config.mapSourceKey || '');
    }

    const loads = this.satelliteLoads;
    const source = new XYZ({
      url: url,
      attributions: this.getSatelliteAttribution(),
      minZoom: config.minZoom,
      maxZoom: config.maxZoom,
      tileLoadFunction: (tile, src) => {
        const imageTile = tile as ImageTile;
        void loads
          .run(
            signal =>
              new Promise<void>((resolve, reject) => {
                const image = imageTile.getImage();
                // Abort replaces the <img> with a blank canvas. Setting
                // .src on that canvas never completes and holds a limiter
                // slot. ImageTile.load() from ERROR allocates a new image.
                if (
                  typeof HTMLCanvasElement !== 'undefined' &&
                  image instanceof HTMLCanvasElement
                ) {
                  reject(new Error('Satellite tile image is not reloadable'));
                  return;
                }
                const tileImage = image as HTMLImageElement;
                const cleanup = () => {
                  signal.removeEventListener('abort', onAbort);
                  tileImage.removeEventListener('load', onLoad);
                  tileImage.removeEventListener('error', onError);
                };
                const onLoad = () => {
                  cleanup();
                  resolve();
                };
                const onError = () => {
                  cleanup();
                  reject(new Error('Satellite tile failed to load'));
                };
                const onAbort = () => {
                  cleanup();
                  // Drop src so WebKit cancels the decode. Do not skip this:
                  // a pan trail of in-flight JPEGs crashed WebContent.
                  tileImage.removeAttribute('src');
                  tileImage.src = '';
                  reject(new TileLoadPausedError());
                };
                if (signal.aborted) {
                  reject(new TileLoadPausedError());
                  return;
                }
                tileImage.addEventListener('load', onLoad, {once: true});
                tileImage.addEventListener('error', onError, {once: true});
                signal.addEventListener('abort', onAbort, {once: true});
                if (signal.aborted) {
                  onAbort();
                  return;
                }
                tileImage.src = src;
              })
          )
          .catch(() => {
            imageTile.setState(TileState.ERROR);
          });
      },
    });

    const layer = new TileLayer({
      source: source,
      visible: false,
      preload: 0,
    });
    layer.set(TILE_LOAD_GATE, loads.gate);
    layer.set(TILE_LOAD_CONTROLLER, loads);
    setSatelliteTileLoadPriority(layer);
    return layer;
  }

  getSatelliteAttribution(): string {
    if (this.config.satelliteSource === 'esri') {
      return '<em>Powered by Esri</em> | Esri, USGS, FAO, NOAA, Maxar, Earthstar Geographics, and the GIS User Community';
    }
    if (this.config.satelliteSource === 'maptiler') {
      return '&copy; MapTiler &copy; OpenStreetMap contributors';
    }
    return '';
  }

  /** Update tile membership without racing another map using the same URL. */
  async storeTileRecord(
    url: string,
    data: Blob,
    set: string,
    trackProgress = false
  ) {
    const cleanURL = url.replace(this.config.mapSourceKey, '');
    return this.tileStore.write(async tx => {
      const tiles = tx.objectStore('tiles');
      const existing: StoredTile | undefined = await requestAsPromise(
        tiles.get([cleanURL])
      );
      const sets = [...new Set([...(existing?.sets ?? []), set])];
      const tileKey = await requestAsPromise(
        tiles.put({url: cleanURL, data, sets})
      );

      // Cache-only records such as style sprites have no associated tile set.
      if (!trackProgress) return {tileKey, size: data.size};
      const tileSet = await this.tileStore.requireTileSet(tx, set);
      tileSet.tileKeys.push(tileKey);
      tileSet.size += data.size;
      await requestAsPromise(tx.objectStore('tileSets').put(tileSet));
      return {tileKey, size: data.size, tileSet};
    });
  }

  /**
   * Get the URL template we should use for tiles
   * Will be implemented by the derived class.
   *
   * @returns the configured tile URL template
   */
  getTileURLTemplate(): string | undefined {
    return TILE_URL_MAP[this.config.mapSource]?.vector?.url;
  }

  /**
   * Get the URL given a set of tile coordinates
   *
   * @param {z, x, y} tile coordinates
   * @returns The URL for this tile
   */
  getURLForTile({
    z,
    x,
    y,
  }: {
    z: number;
    x: number;
    y: number;
  }): string | undefined {
    const urlTemplate = this.getTileURLTemplate();
    if (urlTemplate) {
      return urlTemplate
        .replace('{z}', z.toString())
        .replace('{x}', x.toString())
        .replace('{y}', y.toString())
        .replace('{key}', this.config.mapSourceKey);
    }
  }

  /**
   * Get the blob for a given tile URL, try the cache first or try to download
   * if we are online.
   *
   * @param url Tile URL
   * @returns A blob from the cache or the network or `undefined` if we can't find it
   */
  async getTileBlob(
    url: string | undefined,
    signal?: AbortSignal
  ): Promise<Blob | undefined> {
    if (url) {
      if (this.tileStore.tileDB) {
        // we don't want the map key in the tileDB
        const cleanURL = url.replace(this.config.mapSourceKey, '');
        const image = await this.tileStore.tileDB.get([cleanURL]);
        if (image) return image.data;
      }
      if (signal?.aborted) {
        throw new TileLoadPausedError();
      }
      if (navigator.onLine) {
        const response = await fetch(url, signal ? {signal} : undefined);
        if (signal?.aborted) {
          throw new TileLoadPausedError();
        }
        if (!response.ok) {
          return undefined;
        }
        return await response.blob();
      }
    }
    // fallback, we can't get the tile - offline or no url
    return undefined;
  }

  /**
   * Get the tile grid, will be overridden by subclasses but
   * here git the generic OSM grid
   *
   * @return the tile grid
   */
  getTileGrid() {
    const osm = new OSM();
    return osm.getTileGrid();
  }

  /** Validate every zoom before saving or enumerating any offline tiles. */
  private getOfflineTileRanges(
    extent: Extent,
    minZoom: number,
    maxZoom: number
  ) {
    if (
      !Array.isArray(extent) ||
      extent.length !== 4 ||
      !extent.every(Number.isFinite) ||
      !(extent[0] < extent[2] && extent[1] < extent[3])
    ) {
      throw new Error(
        'Invalid offline map extent. Please select another area.'
      );
    }

    const tileGrid = this.getTileGrid();
    if (
      !tileGrid ||
      !Number.isFinite(minZoom) ||
      !Number.isFinite(maxZoom) ||
      minZoom > maxZoom
    ) {
      throw new Error('Invalid offline map zoom range.');
    }

    const ranges = [];
    let count = 0;
    const invalidRangeMessage =
      'Invalid offline map tile range. Please select another area.';

    // Keep the original fractional steps and bound each rounded zoom to the grid.
    for (let zoom = minZoom; zoom <= maxZoom; zoom += 1) {
      const z = Math.ceil(zoom);
      if (
        !Number.isSafeInteger(z) ||
        z < tileGrid.getMinZoom() ||
        z > tileGrid.getMaxZoom()
      ) {
        throw new Error('Invalid offline map zoom range.');
      }

      const range = tileGrid.getTileRangeForExtentAndZ(extent, z);
      const {minX, minY, maxX, maxY} = range;
      const [width, height] = range.getSize();

      // Incrementing an infinite or unsafe tile index can stall the main thread.
      if (
        ![minX, minY, maxX, maxY].every(Number.isSafeInteger) ||
        width < 0 ||
        height < 0
      ) {
        throw new Error(invalidRangeMessage);
      }
      // Like OpenLayers forEachTileCoord, skip zooms where a narrow extent
      // rounds to an empty range.
      if (width === 0 || height === 0) {
        continue;
      }
      count += width * height;
      if (!Number.isSafeInteger(count)) {
        throw new Error(
          'Offline map is too large. Please select a smaller area.'
        );
      }
      ranges.push({z, range});
    }
    if (count === 0) throw new Error(invalidRangeMessage);
    return {ranges, count};
  }

  /** Estimate the download size in MB from the inclusive tile ranges. */
  async estimateSizeForRegion(extent: Extent) {
    const {count} = this.getOfflineTileRanges(extent, START_ZOOM, MAX_ZOOM);
    const averageSize = 100; // kb
    return Math.round((count * averageSize) / 1024);
  }

  /** Share baseline setup across stores without waiting for the background download. */
  async createBaselineTileSet() {
    if (baselineSetup) return baselineSetup;

    const BASELINE_ZOOM = 2;
    const setName = '_baseline';
    if (!this.tileStore.tileSetDB || this.isDownloadTileSetActive(setName))
      return;
    const worldExtent = this.getTileGrid()?.getExtent();
    if (!worldExtent) return;

    baselineSetup = this.getTileSet(setName).then(async existing => {
      if (existing) return;
      const tileSet = await this.createTileSet(
        worldExtent,
        setName,
        0,
        BASELINE_ZOOM
      );
      void this.downloadTileSet(setName).catch(error => {
        if (!isOfflineMapDownloadCancelledError(error)) {
          console.error('Baseline map download failed', error);
        }
      });
      return tileSet;
    });
    try {
      return await baselineSetup;
    } finally {
      baselineSetup = undefined;
    }
  }

  /**
   * createTileSet - create a tile set that will be used to cache tiles
   *
   * @param extent The extent of the region to get tiles for (EPSG:3857)
   * @param setName The name of the set to store the tiles in
   * @param minZoom The minimum zoom level to get tiles for
   * @param maxZoom The maximum zoom level to get tiles for
   * @param options Optional metadata for project downloads and replacement
   */
  async createTileSet(
    extent: Extent,
    setName: string,
    minZoom = START_ZOOM,
    maxZoom = MAX_ZOOM,
    options?: {
      projectId?: string;
      label?: string;
      replaceIfExists?: boolean;
      offlineMapRegion?: import('@faims3/data-model').OfflineMapRegion;
    }
  ) {
    this.getOfflineTileRanges(extent, minZoom, maxZoom);
    const existingTileSet = await this.tileStore.tileSetDB.get([setName]);
    if (existingTileSet) {
      if (options?.replaceIfExists) {
        await this.removeTileSet(setName);
      } else {
        throw new Error(
          `Offline map '${setName}' already exists, please choose a different name`
        );
      }
    }
    // create a record for this region
    const tileSet: StoredTileSet = {
      setName,
      extent,
      minZoom,
      maxZoom,
      size: 0,
      expectedTileCount: 0,
      created: new Date(),
      tileKeys: [],
      ...(options?.projectId !== undefined
        ? {projectId: options.projectId}
        : {}),
      ...(options?.label !== undefined ? {label: options.label} : {}),
      ...(options?.offlineMapRegion !== undefined
        ? {offlineMapRegion: options.offlineMapRegion}
        : {}),
    };
    await this.tileStore.tileSetDB.put(tileSet);

    return tileSet;
  }

  /**
   * downloadTileSet - download tiles for a tileSet if not already cached.
   *
   * Runs in batches and dispatches `offline-map-download` events as tiles land.
   * Missing tiles leave the saved tiles intact and reject after the last batch.
   * Call {@link requestCancelDownloadTileSet} to abort; cancellation removes the
   * partial tile set and throws {@link OfflineMapDownloadCancelledError}.
   *
   * @param setName The name of the set to download tiles for
   */
  async downloadTileSet(setName: string) {
    this.assertInactive(setName);
    const controller = new AbortController();
    const promise = this.runDownload(setName, controller.signal);
    activeDownloads.set(setName, {controller, promise});
    notifyDownloadActivity({setName, state: 'started'});
    let state: OfflineMapDownloadActivity['state'] = 'completed';
    try {
      await promise;
    } catch (error) {
      state = isOfflineMapDownloadCancelledError(error)
        ? 'cancelled'
        : 'failed';
      throw error;
    } finally {
      activeDownloads.delete(setName);
      notifyDownloadActivity({setName, state});
    }
  }

  /** Keep the download active until every started write has settled. */
  private async runDownload(setName: string, signal: AbortSignal) {
    const ranges = await this.tileStore.write(async tx => {
      const tileSet = await this.tileStore.requireTileSet(tx, setName);
      const {ranges, count} = this.getOfflineTileRanges(
        tileSet.extent,
        tileSet.minZoom,
        tileSet.maxZoom
      );
      tileSet.expectedTileCount = count;
      await requestAsPromise(tx.objectStore('tileSets').put(tileSet));
      return ranges;
    });

    let missingTiles = false;
    for (const batch of tileBatches(ranges)) {
      if (signal.aborted) break;
      // Promise.all would release the activity guard on the first failure,
      // while other tiles in the same batch could still be writing.
      const results = await Promise.allSettled(
        batch.map(async ([z, x, y]) => {
          const url = this.getURLForTile({z, x, y});
          const blob = await this.getTileBlob(url, signal);
          if (signal.aborted) return;
          if (!url || !blob) {
            missingTiles = true;
            return;
          }

          const {tileSet: updated} = await this.storeTileRecord(
            url,
            blob,
            setName,
            true
          );
          if (!signal.aborted) {
            dispatchEvent(
              new CustomEvent('offline-map-download', {detail: updated})
            );
          }
        })
      );
      if (signal.aborted) break;
      const failure = results.find(result => result.status === 'rejected');
      if (failure) throw failure.reason;
    }

    if (signal.aborted) {
      await this.deleteTileSet(setName);
      throw new OfflineMapDownloadCancelledError(setName);
    }
    if (missingTiles) {
      throw new Error('Download incomplete. Some map tiles were unavailable.');
    }
  }

  // return all stored tile-sets except for 'system' tile-sets
  // who's name starts with '_'
  async getTileSets() {
    if (this.tileStore.tileSetDB) {
      const tileSets = await this.tileStore.tileSetDB.getAll();
      return tileSets
        ?.filter(ts => !ts.setName.startsWith('_'))
        .sort((a, b) => b.created.getTime() - a.created.getTime());
    } else {
      return [];
    }
  }

  /** Get a stored tile set by its internal id. */
  async getTileSet(setName: string): Promise<StoredTileSet | undefined> {
    return this.tileStore.tileSetDB.get([setName]);
  }

  /** Update the user-visible name of a stored tile set. */
  async renameTileSet(setName: string, label: string): Promise<StoredTileSet> {
    this.assertInactive(setName);
    return this.tileStore.write(async tx => {
      const sets = tx.objectStore('tileSets');
      const tileSet = await this.tileStore.requireTileSet(tx, setName);
      tileSet.label = label;
      await requestAsPromise(sets.put(tileSet));
      return tileSet;
    });
  }

  /** Get the stored offline map associated with a project. */
  async getTileSetForProject(
    projectId: string
  ): Promise<StoredTileSet | undefined> {
    const tileSets = await this.tileStore.tileSetDB.getAll();

    return tileSets
      ?.filter(tileSet => tileSet.projectId === projectId)
      .sort((a, b) => b.created.getTime() - a.created.getTime())[0];
  }

  /** Only the download owner may remove a map during cancellation. */
  async removeTileSet(setName: string) {
    this.assertInactive(setName);
    await this.deleteTileSet(setName);
  }

  /** Drop this map's ownership and delete only tiles with no remaining owner. */
  private async deleteTileSet(setName: string) {
    await this.tileStore.write(async tx => {
      const sets = tx.objectStore('tileSets');
      const tiles = tx.objectStore('tiles');
      const tileSet = await this.tileStore.requireTileSet(tx, setName);

      for (const key of tileSet.tileKeys) {
        const tile: StoredTile | undefined = await requestAsPromise(
          tiles.get(key)
        );
        if (!tile?.sets.includes(setName)) continue;
        tile.sets = tile.sets.filter(owner => owner !== setName);
        if (tile.sets.length) {
          await requestAsPromise(tiles.put(tile));
        } else {
          await requestAsPromise(tiles.delete(key));
        }
      }
      await requestAsPromise(sets.delete([setName]));
    });
  }

  /** Remove all tile sets tagged with `projectId` (see {@link StoredTileSet.projectId}). */
  async removeTileSetsForProject(projectId: string) {
    const tileSets = await this.tileStore.tileSetDB.getAll();
    if (!tileSets) {
      return;
    }
    for (const tileSet of tileSets) {
      if (tileSet.projectId !== projectId) continue;
      // Active downloads remove their partial map as part of cancellation.
      if (await this.cancelDownloadTileSet(tileSet.setName)) continue;
      await this.removeTileSet(tileSet.setName);
    }
  }

  /**
   * mapCacheIncludes - check whether our cache has maps to show a set of features
   *
   * @param features An array of features
   * @returns True if all features are contained within at least one tileSet extent
   */
  async mapCacheIncludes(features: Feature<Geometry>[]): Promise<boolean> {
    // If no features provided, return true (nothing to check)
    if (features.length === 0) {
      return true;
    }

    // Get all available tile sets once
    const tileSets = await this.tileStore.tileSetDB.getAll();
    if (!tileSets || tileSets.length === 0) {
      // No tile sets available, so features can't be included
      return false;
    }

    // Check each feature
    for (const feature of features) {
      const featureExtent = feature.getGeometry()?.getExtent();

      // If we can't determine the extent, skip this feature
      if (!featureExtent) {
        continue;
      }

      // Check if this feature is contained in any tile set
      let featureFound = false;
      for (const tileSet of tileSets) {
        if (tileSet.setName.startsWith('_')) {
          // Skip system tileSets
          continue;
        }
        if (containsExtent(tileSet.extent, featureExtent)) {
          featureFound = true;
          break; // No need to check other tile sets once we find one
        }
      }

      // If this feature isn't in any tile set, return false immediately
      if (!featureFound) {
        return false;
      }
    }

    // If we got here, all features were found in at least one tile set
    return true;
  }

  /** Get the tile layer for this store - implemented by subclasses */
  abstract getTileLayer(): TileLayer | VectorTileLayer;

  /** Get the attribution string for this tile source */
  abstract getAttribution():
    | string
    | ReturnType<VectorTileSource['getAttributions']>;
}

export class ImageTileStore extends TileStoreBase {
  declare source: ImageTileSource;
  declare tileLayer: TileLayer;

  constructor(config: MapConfig) {
    super(config);
    this.source = new ImageTileSource({
      attributions: ATTRIBUTION,
      loader: this.tileLoader.bind(this),
    });
    this.tileLayer = new TileLayer({source: this.source});
  }

  getTileGrid() {
    return this.source.getTileGrid();
  }

  getTileLayer() {
    return this.tileLayer;
  }

  getAttribution() {
    return '&copy; OSM contributors';
  }

  async getTileAsDataURL(
    z: number,
    x: number,
    y: number
  ): Promise<string | null> {
    const image = await this.getTileBlob(this.getURLForTile({z, x, y}));
    return new Promise((resolve, reject) => {
      if (!image) {
        resolve(null);
      } else {
        const reader = new FileReader();
        reader.onloadend = () => {
          resolve(reader.result as string);
        };
        reader.onerror = reject;
        reader.readAsDataURL(image);
      }
    });
  }

  /**
   * @param {number} z The tile z coordinate.
   * @param {number} x The tile x coordinate.
   * @param {number} y The tile y coordinate.
   * @param {LoaderOptions} options The loader options.
   * @return {Promise<HTMLImageElement>} Resolves with a loaded image.
   */
  async tileLoader(
    z: number,
    x: number,
    y: number,
    options: LoaderOptions
  ): Promise<HTMLImageElement> {
    const image = new Image();
    image.crossOrigin = options.crossOrigin ?? null;
    image.src = (await this.getTileAsDataURL(z, x, y)) || '';
    return image;
  }
}

// A vector tile source

// For debugging the map style problem we'll keep track of any failed
// URL requests from map styling.
export const failedURLs = new Set<string>();

export class VectorTileStore extends TileStoreBase {
  declare source: VectorTileSource;
  declare tileLayer: VectorTileLayer;
  private readonly streetsLoads: TileLoadController =
    createTileLoadController();

  constructor(config: MapConfig) {
    super(config);
    this.source = new VectorTileSource({
      attributions: ATTRIBUTION,
      url: this.getTileURLTemplate(),
      format: new MVT(),
      maxZoom: 14,
      tileLoadFunction: this.tileLoader.bind(this),
    });

    this.tileLayer = new VectorTileLayer({
      source: this.source,
      background: 'hsl(40, 26%, 93%)',
      preload: 0,
    });
    this.tileLayer.set(TILE_LOAD_GATE, this.streetsLoads.gate);
    this.tileLayer.set(TILE_LOAD_CONTROLLER, this.streetsLoads);
    bindVectorTileBackgroundToLayerOpacity(this.tileLayer);
    this.preCacheSprites();
    void applyStyle(this.tileLayer, getMapStylesheet(this.config.mapStyle), {
      transformRequest: this.transformRequest.bind(this),
    }).then(() => {
      bindVectorTileBackgroundToLayerOpacity(this.tileLayer);
    });
  }

  // Some URLs are used in map styling, we want to make sure we have them
  // for offline use.  Would be nice to extract these from the style
  // object but I can't see how to do that. For now we'll just hard
  // code them here.
  async preCacheSprites() {
    const spriteURLs = [
      'https://openmaptiles.github.io/maptiler-basic-gl-style/sprite@2x.json',
      'https://openmaptiles.github.io/maptiler-basic-gl-style/sprite.json',
    ];
    for (const spriteURL of spriteURLs) {
      await this.transformRequest(spriteURL);
    }
  }

  async transformRequest(url: string) {
    const fullURL = url.replace('{key}', this.config.mapSourceKey);
    const blob = await this.getTileBlob(fullURL);
    if (blob) {
      this.storeTileRecord(fullURL, blob, '_cache');
      const response = new Response(blob);
      // need to very explicity set the url which is supposed to be read only
      Object.defineProperty(response, 'url', {value: fullURL});
      return response;
    } else {
      failedURLs.add(fullURL);
      return fullURL;
    }
  }

  /**
   * Get the URL template we should use for tiles
   * @returns the configured tile URL template
   */
  getTileURLTemplate(): string | undefined {
    return TILE_URL_MAP[this.config.mapSource]['vector']?.url;
  }

  getTileGrid() {
    return this.source.getTileGrid();
  }

  getTileLayer() {
    return this.tileLayer;
  }

  getAttribution() {
    return this.source.getAttributions();
  }

  /**
   * Load one streets tile from the cache or the network.
   * OpenLayers holds the shared tile queue until this tile leaves LOADING.
   * A miss or a bad decode has to set ERROR, or later tiles — including
   * contextual layers — never start.
   */
  tileLoader(tile: Tile) {
    const vTile = tile as VectorTile<FeatureLike>;
    vTile.setLoader(async (extent, _resolution, projection) => {
      try {
        await this.streetsLoads.run(async signal => {
          if (signal.aborted) {
            throw new TileLoadPausedError();
          }
          const tileCoords = vTile.getTileCoord();
          const tileUrl = this.getURLForTile({
            z: tileCoords[0],
            x: tileCoords[1],
            y: tileCoords[2],
          });
          const blob = await this.getTileBlob(tileUrl, signal);
          if (signal.aborted) {
            throw new TileLoadPausedError();
          }
          if (!blob) {
            vTile.setState(TileState.ERROR);
            return;
          }
          const features = vTile
            .getFormat()
            .readFeatures(await blob.arrayBuffer(), {
              extent,
              featureProjection: projection,
            });
          if (signal.aborted) {
            throw new TileLoadPausedError();
          }
          vTile.setFeatures(features);
        });
      } catch {
        vTile.setState(TileState.ERROR);
      }
      return [];
    });
  }
}

/**
 * Factory function to create the appropriate tile store based on map style.
 */
export const createTileStore = (config: MapConfig): TileStoreBase => {
  // Later we may wish to generate image tile stores instead of vector - based
  // on the config
  /**
  if (config.mapStyle === 'satellite') {
    return new ImageTileStore(config);
  }
  */
  return new VectorTileStore(config);
};
