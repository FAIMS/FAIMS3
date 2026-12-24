// SPDX-License-Identifier: Apache-2.0
import type {FeatureLike} from 'ol/Feature';
import {get as getProjection, transformExtent} from 'ol/proj';
import TileRange from 'ol/TileRange';
import TileState from 'ol/TileState';
import type VectorTile from 'ol/VectorTile';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import {
  SATELLITE_TILE_LOAD_PRIORITY,
  TILE_LOAD_CONTROLLER,
  TILE_LOAD_GATE,
  TILE_LOAD_PRIORITY,
  tileLoadController,
} from '../tileLoadControl';
import {VectorTileStore} from './TileStore';
import {IDBObjectStore} from '../IDBObjectStore';
import type {StoredTileSet} from './types';

vi.mock('ol-mapbox-style', () => ({
  applyStyle: vi.fn().mockResolvedValue(undefined),
}));

const OSM_CONFIG = {
  mapSource: 'osm',
  mapSourceKey: '',
  mapStyle: 'basic' as const,
};

const WORLD_EXTENT = [-20037508, -20037508, 20037508, 20037508];

function streetTile(store: VectorTileStore, z: number, x: number, y: number) {
  const projection = getProjection('EPSG:3857');
  expect(projection).toBeTruthy();
  const tile = store.source.getTile(z, x, y, 1, projection!);
  expect(tile.getState()).not.toBe(TileState.EMPTY);
  return tile;
}

function fakeVectorTile(coord: [number, number, number]) {
  const tile: {
    state: number;
    features?: FeatureLike[];
    loader?: (
      extent: number[],
      resolution: number,
      projection: ReturnType<typeof getProjection>
    ) => Promise<unknown>;
    setLoader: (loader: NonNullable<(typeof tile)['loader']>) => void;
    getTileCoord: () => [number, number, number];
    getFormat: () => {readFeatures: () => FeatureLike[]};
    setFeatures: (features: FeatureLike[]) => void;
    setState: (state: number) => void;
    getState: () => number;
  } = {
    state: TileState.IDLE,
    setLoader(loader) {
      tile.loader = loader;
    },
    getTileCoord: () => coord,
    getFormat: () => ({
      readFeatures() {
        return [{} as FeatureLike];
      },
    }),
    setFeatures(features) {
      tile.features = features;
      tile.state = TileState.LOADED;
    },
    setState(state) {
      tile.state = state;
    },
    getState() {
      return tile.state;
    },
  };
  return tile;
}

describe('offline tile enumeration', () => {
  let store: VectorTileStore;
  let originalDB: IDBObjectStore<StoredTileSet>;
  let tileSet: StoredTileSet;

  beforeEach(() => {
    vi.spyOn(VectorTileStore.prototype, 'preCacheSprites').mockResolvedValue();
    store = new VectorTileStore(OSM_CONFIG);
    originalDB = store.tileStore.tileSetDB;
    const db = new IDBObjectStore<StoredTileSet>(null, 'tileSets', ['setName']);
    store.tileStore.tileSetDB = db;
    tileSet = {
      setName: 'region',
      extent: [1000, 1000, 8000, 6000],
      minZoom: 2,
      maxZoom: 14,
      expectedTileCount: 0,
      tileKeys: [],
      size: 0,
      created: new Date(),
    };
    vi.spyOn(db, 'get').mockResolvedValue(tileSet);
    vi.spyOn(db, 'put').mockResolvedValue(tileSet.setName);
    vi.spyOn(store, 'getTileBlob').mockResolvedValue(new Blob(['tile']));
    vi.spyOn(store, 'storeTileRecord').mockImplementation(async url => ({
      tileKey: url,
      size: 4,
    }));
  });

  afterEach(() => {
    store.tileStore.tileSetDB = originalDB;
    vi.restoreAllMocks();
  });

  /** Check both new selections and previously persisted tile sets. */
  async function expectRejectedRegion(message: RegExp) {
    const {extent, setName} = tileSet;
    await expect(store.estimateSizeForRegion(extent)).rejects.toThrow(message);
    await expect(store.createTileSet(extent, setName)).rejects.toThrow(message);
    await expect(store.downloadTileSet(setName)).rejects.toThrow(message);
    expect(store.isDownloadTileSetActive(setName)).toBe(false);
    expect(store.tileStore.tileSetDB.put).not.toHaveBeenCalled();
    expect(store.getTileBlob).not.toHaveBeenCalled();
  }

  it.each([
    [0, 0, Infinity, 1],
    [-Infinity, 0, 1, 1],
    [0, NaN, 1, 1],
    [2, 0, 1, 1],
    [0, 2, 1, 1],
    [0, 0, 0, 1],
    [0, 0, 1, 0],
    [0, 0, 1],
  ])('rejects invalid extent %#', async (...extent) => {
    tileSet.extent = extent;
    const grid = store.getTileGrid()!;
    const derive = vi
      .spyOn(grid, 'getTileRangeForExtentAndZ')
      .mockImplementation(() => {
        throw new Error('Unexpected grid access');
      });
    await expectRejectedRegion(/Invalid offline map extent/);
    expect(derive).not.toHaveBeenCalled();
  });

  it.each([
    new TileRange(-Infinity, Infinity, NaN, NaN),
    new TileRange(2, 0, 0, 1),
    new TileRange(0, 1, 2, 0),
    new TileRange(2, 1, 0, 1),
    new TileRange(0, 0.5, 0, 1),
    new TileRange(0, Number.MAX_SAFE_INTEGER + 1, 0, 1),
  ])('rejects invalid tile range %j', async range => {
    vi.spyOn(store.getTileGrid()!, 'getTileRangeForExtentAndZ').mockReturnValue(
      range
    );
    await expectRejectedRegion(/Invalid offline map tile range/);
  });

  it('rejects unsafe counts even when the tile indices are safe', async () => {
    vi.spyOn(store.getTileGrid()!, 'getTileRangeForExtentAndZ').mockReturnValue(
      new TileRange(0, Number.MAX_SAFE_INTEGER - 1, 0, 0)
    );
    await expectRejectedRegion(/too large/);
  });

  it.each([Infinity, NaN, Number.MAX_SAFE_INTEGER + 1])(
    'rejects unsafe stored zoom %s',
    async maxZoom => {
      tileSet.maxZoom = maxZoom;
      await expect(store.downloadTileSet(tileSet.setName)).rejects.toThrow(
        /zoom range/
      );
      expect(store.isDownloadTileSetActive(tileSet.setName)).toBe(false);
    }
  );

  it('rounds each fractional zoom up after checking the original bounds', async () => {
    tileSet.minZoom = 2.5;
    tileSet.maxZoom = 4.25;
    await store.downloadTileSet(tileSet.setName);
    expect(tileSet.tileKeys).toEqual([
      store.getURLForTile({z: 3, x: 4, y: 3}),
      store.getURLForTile({z: 4, x: 8, y: 7}),
    ]);
  });

  it('supports the whole-world baseline at zooms zero through two', async () => {
    tileSet.extent = store.getTileGrid()!.getExtent()!;
    tileSet.minZoom = 0;
    tileSet.maxZoom = 2;
    await store.downloadTileSet(tileSet.setName);
    expect(tileSet.expectedTileCount).toBe(1 + 4 + 16);
    expect(tileSet.tileKeys).toHaveLength(21);
  });

  it.each([
    {area: 'ordinary region', extent: [1000, 1000, 8000, 6000]},
    {area: 'small region across a tile boundary', extent: [-20, -20, 20, 20]},
    {
      area: 'narrow region with an empty zoom level',
      extent: transformExtent(
        [134.999775, -34, 135.00018, -33.995],
        'EPSG:4326',
        'EPSG:3857'
      ),
    },
    {
      area: 'region crossing the antimeridian',
      extent: transformExtent(
        [179.99, -1, 180.01, -0.99],
        'EPSG:4326',
        'EPSG:3857'
      ),
    },
  ])('matches OpenLayers across batches for a $area', async ({extent}) => {
    tileSet.extent = extent;
    const expected: string[] = [];
    for (let z = tileSet.minZoom; z <= tileSet.maxZoom; z++) {
      store.getTileGrid()!.forEachTileCoord(tileSet.extent, z, ([z, x, y]) => {
        expected.push(store.getURLForTile({z, x, y})!);
      });
    }
    expect(expected.length).toBeGreaterThan(10);
    await expect(store.estimateSizeForRegion(tileSet.extent)).resolves.toBe(
      Math.round((expected.length * 100) / 1024)
    );
    await store.downloadTileSet(tileSet.setName);
    expect(tileSet.expectedTileCount).toBe(expected.length);
    expect(tileSet.tileKeys).toEqual(expected);
    expect(store.isDownloadTileSetActive(tileSet.setName)).toBe(false);
  });
});

describe('VectorTileStore.tileLoader', () => {
  let getTileBlob: MockInstance<VectorTileStore['getTileBlob']>;
  let originalOnLineDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new Error('network disabled'))
    );
    originalOnLineDescriptor = Object.getOwnPropertyDescriptor(
      navigator,
      'onLine'
    );
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      get: () => false,
    });
    // Constructor pre-caches style sprites. Stub before construct so those
    // fetches never touch IndexedDB.
    getTileBlob = vi
      .spyOn(VectorTileStore.prototype, 'getTileBlob')
      .mockResolvedValue(undefined);
  });

  afterEach(() => {
    if (originalOnLineDescriptor) {
      Object.defineProperty(navigator, 'onLine', originalOnLineDescriptor);
    } else {
      Reflect.deleteProperty(navigator, 'onLine');
    }
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('sets ERROR on a cache/network miss so the tile leaves LOADING', async () => {
    const store = new VectorTileStore(OSM_CONFIG);
    const tile = streetTile(store, 1, 0, 0);
    tile.load();
    await vi.waitFor(() => {
      expect(tile.getState()).toBe(TileState.ERROR);
    });
  });

  it('sets ERROR when the tile bytes cannot be decoded', async () => {
    getTileBlob.mockImplementation(async (url: string | undefined) =>
      url?.includes('.pbf') ? new Blob([new Uint8Array([1, 2, 3])]) : undefined
    );
    const store = new VectorTileStore(OSM_CONFIG);
    const tile = streetTile(store, 1, 1, 0);
    tile.load();
    await vi.waitFor(() => {
      expect(tile.getState()).toBe(TileState.ERROR);
    });
  });

  it('lets a later tile start after a miss reaches ERROR', async () => {
    getTileBlob.mockImplementation(async (url: string | undefined) => {
      if (!url?.includes('.pbf')) {
        return undefined;
      }
      if (url.includes('/1/0/0.pbf')) {
        return undefined;
      }
      return {
        arrayBuffer: async () => new Uint8Array([4, 5, 6]).buffer,
      } as Blob;
    });
    const store = new VectorTileStore(OSM_CONFIG);
    const missed = fakeVectorTile([1, 0, 0]);
    const later = fakeVectorTile([1, 1, 0]);
    const projection = getProjection('EPSG:3857');
    store.tileLoader(missed as unknown as VectorTile<FeatureLike>);
    store.tileLoader(later as unknown as VectorTile<FeatureLike>);
    await missed.loader?.(WORLD_EXTENT, 1, projection);
    await later.loader?.(WORLD_EXTENT, 1, projection);
    expect(missed.getState()).toBe(TileState.ERROR);
    expect(later.getState()).toBe(TileState.LOADED);
    expect(later.features).toHaveLength(1);
  });

  it('refuses a streets tile during a pan instead of fetching it', async () => {
    const store = new VectorTileStore(OSM_CONFIG);
    getTileBlob.mockClear();
    tileLoadController(store.tileLayer)!.gate.startInteraction();
    const tile = fakeVectorTile([1, 0, 0]);
    const projection = getProjection('EPSG:3857');
    store.tileLoader(tile as unknown as VectorTile<FeatureLike>);
    await tile.loader?.(WORLD_EXTENT, 1, projection);
    expect(
      getTileBlob.mock.calls.some(([url]) => String(url).includes('.pbf'))
    ).toBe(false);
    expect(tile.getState()).toBe(TileState.ERROR);
  });

  it('fades the streets backdrop when layer opacity changes', () => {
    const store = new VectorTileStore(OSM_CONFIG);
    store.tileLayer.setOpacity(0.4);
    const background = store.tileLayer.getBackground();
    expect(typeof background).toBe('function');
    expect((background as (resolution: number) => string)(1)).toBe(
      'hsla(40, 26%, 93%, 0.4)'
    );
  });

  it('attaches a load gate to streets and satellite layers', () => {
    const store = new VectorTileStore({
      ...OSM_CONFIG,
      satelliteSource: 'maptiler',
      mapSourceKey: 'test-key',
    });
    expect(store.tileLayer.get(TILE_LOAD_GATE)).toBeDefined();
    const satellite = store.getSatelliteLayer();
    expect(satellite?.get(TILE_LOAD_GATE)).toBeDefined();
    expect(satellite?.get(TILE_LOAD_CONTROLLER)).toBeDefined();
    expect(satellite?.get(TILE_LOAD_PRIORITY)).toBe(
      SATELLITE_TILE_LOAD_PRIORITY
    );
  });

  it('cancels an in-flight satellite image when the layer queue stops', async () => {
    const store = new VectorTileStore({
      ...OSM_CONFIG,
      satelliteSource: 'maptiler',
      mapSourceKey: 'test-key',
    });
    const layer = store.getSatelliteLayer();
    expect(layer).toBeDefined();
    const loadFn = layer!.getSource()!.getTileLoadFunction();
    const image = {
      src: 'about:blank',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      removeAttribute(name: string) {
        if (name === 'src') {
          image.src = '';
        }
      },
    };
    const tile = {
      getImage: () => image,
      setState: vi.fn(),
    };
    loadFn(tile as never, 'https://example.com/sat/1/0/0.jpg');
    await vi.waitFor(() => {
      expect(image.src).toContain('example.com');
    });
    tileLoadController(layer!)!.stop();
    expect(image.src).toBe('');
    await vi.waitFor(() => {
      expect(tile.setState).toHaveBeenCalledWith(TileState.ERROR);
    });
  });

  it('marks a satellite tile ERROR when the image fails to load', async () => {
    const store = new VectorTileStore({
      ...OSM_CONFIG,
      satelliteSource: 'maptiler',
      mapSourceKey: 'test-key',
    });
    const layer = store.getSatelliteLayer();
    expect(layer).toBeDefined();
    const loadFn = layer!.getSource()!.getTileLoadFunction();
    const listeners: Record<string, () => void> = {};
    const image = {
      src: 'about:blank',
      addEventListener: vi.fn((type: string, listener: () => void) => {
        listeners[type] = listener;
      }),
      removeEventListener: vi.fn(),
      removeAttribute: vi.fn(),
    };
    const tile = {
      getImage: () => image,
      setState: vi.fn(),
    };
    loadFn(tile as never, 'https://example.com/sat/1/0/0.jpg');
    await vi.waitFor(() => {
      expect(image.src).toContain('example.com');
    });
    listeners.error?.();
    await vi.waitFor(() => {
      expect(tile.setState).toHaveBeenCalledWith(TileState.ERROR);
    });
  });
});
