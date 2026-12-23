// SPDX-License-Identifier: Apache-2.0

/**
 * MapComponent.tsx
 * This component renders an interactive OpenLayers map with support for:
 * - Real-time GPS tracking (blue dot, accuracy circle)
 * - Device-compass bearing triangle (GPS course-over-ground as fallback)
 * - Offline map support using cached tiles
 * - Dynamic center control and zooming
 * - Integration with parent component through callback
 */

import {Capacitor} from '@capacitor/core';
import {Geolocation, Position} from '@capacitor/geolocation';
import {Box} from '@mui/material';
import {View} from 'ol';
import {Extent} from 'ol/extent';
import Feature from 'ol/Feature';
import {Point} from 'ol/geom';
import Polygon, {circular} from 'ol/geom/Polygon';
import {
  DoubleClickZoom,
  DragPan,
  KeyboardPan,
  KeyboardZoom,
  MouseWheelZoom,
  PinchRotate,
  PinchZoom,
} from 'ol/interaction';
import VectorLayer from 'ol/layer/Vector';
import Map from 'ol/Map';
import {transform, transformExtent} from 'ol/proj';
import VectorSource from 'ol/source/Vector';
import {Fill, RegularShape, Stroke, Style} from 'ol/style';
import CircleStyle from 'ol/style/Circle';
import {
  ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  type DeviceHeadingUpdate,
  useDeviceHeading,
} from '../../hooks/useDeviceHeading';
import {getCoordinates, useCurrentLocation} from '../../hooks/useLocation';
import {logWarn} from '../../logging';
import {
  CompassReference,
  displayHeadingDegrees,
  isFiniteHeading,
} from './heading';
import {headingIndicatorCoordinate} from './headingIndicator';
import {loadLastLocation, saveLastLocation} from './lastKnownLocation';
import {magneticDeclination} from './magneticDeclination';
import {mapAttributionSx} from './mapAttributionSx';
import {topVisibleAttribution} from './mapHelpers';
import {useIsOnline} from './useIsOnline';
import {
  CenterOnLocationControl,
  CompassControl,
  FullscreenControl,
  UseCurrentLocationControl,
  ZoomControl,
} from './controls/map-controls';
import {MapControlsOverlay, MapControlStack} from './controls/primitives';
import {useMapFullscreen} from './useMapFullscreen';
import {MapControlThemeProvider} from './mapTheme';
import {MapConfig} from './types';
import {
  applyBaseMapLayerPaint,
  BASE_MAP_SATELLITE_ID,
  BASE_MAP_VECTOR_ID,
  readBaseMapLayersState,
} from './baseMapLayers';
import {ContextualLayersControl} from './ContextualLayersControl';
import {GPS_CURSOR_LAYER_Z_INDEX} from './layerStack';
import type {RecordFormLayer, RecordFormLayerPatch} from './recordFormLayers';
import {useBaseMapLayers} from './useBaseMapLayers';
import {useBaseMapTileLoads} from './useBaseMapTileLoads';
import {useContextualMapLayers} from './useContextualMapLayers';
import {
  PrioritizedTileMap,
  startProgrammaticCameraMove,
  stopAllTileLoads,
} from './tileLoadControl';
import {createTileStore} from './tileDB/TileStore';

export const defaultMapProjection = 'EPSG:3857';
const MAX_ZOOM = 20;
const MIN_ZOOM = 12;
const MAP_VIEW_FIT_PADDING_PX = [24, 24, 24, 24];
// Minimum speed (m/s) required to use GPS course as a heading fallback.
const GPS_HEADING_MIN_SPEED_MPS = 0.5;
// fallback to Sydney
const FALLBACK_MAP_CENTER: [number, number] = [151.2093, -33.8688];
/** Wait before watching the location again after an error on iOS. */
const IOS_WATCH_RESTART_MS = 10_000;

function clearGpsWatch(id: string): void {
  Geolocation.clearWatch({id}).catch(error =>
    logWarn('Failed to clear GPS watch:', error)
  );
}

/**
 * Instant jump when duration is omitted. `view.animate` treats a missing
 * duration as 1000 ms, which is why native fly-to must use setCenter.
 */
function moveViewCenter(
  view: View,
  center: number[],
  duration: number | undefined
) {
  if (duration === undefined) {
    view.setCenter(center);
    return;
  }
  view.animate({center, duration});
}

/**
 * A Map component for all our mapping needs.
 * Props:
 *   parentSetMap - callback from the parent component, called with the map element once it has been created.
 *   center: optional, the map center. If not supplied we try to get the current location or back off to Sydney.
 */
export interface MapComponentProps {
  config: MapConfig;
  parentSetMap: (map: Map) => void;
  center?: [number, number]; // in EPSG:4326
  extent?: Extent; // note that the extent should be in EPSG:4326, not in the map projection
  zoom?: number;

  // Additional controls to embed into the map - with associated callbacks
  additionalControls?: {
    // Adds a button which, when current location is available, chooses this
    // location
    setSelectionAsCurrentLocation?: (point: Point) => void;
  };

  // Optional content rendered over the top of the map (e.g. an instruction
  // banner). Laid out by the controls overlay so it never collides with the
  // control buttons.
  topOverlay?: ReactNode;

  /** When false, hides zoom, compass, layers, and location controls. */
  showControls?: boolean;

  /**
   * When true, shows a top-right control that expands this map into a
   * lightbox-style fullscreen view. Opt-in so hosts that are already
   * fullscreen (the map field dialog) do not nest another overlay.
   */
  enableFullscreen?: boolean;

  /**
   * Reports the committed fullscreen state before the next paint,
   * allowing the host to coordinate overlay behaviour.
   */
  onFullscreenChange?: (isFullscreen: boolean) => void;

  /**
   * Optional guard for fullscreen toggling and Escape dismissal.
   * Return false to prevent a fullscreen transition.
   */
  canChangeFullscreen?: () => boolean;

  /** Whether to auto-fly to the first valid current location. Defaults to true. */
  autoFlyToCurrentLocation?: boolean;

  /** When true, disables user map navigation such as pan, zoom, and rotation. */
  lockNavigation?: boolean;

  /**
   * Per-form record geometry on the overview map. Listed in the Layers panel
   * with the same visibility and vector paint controls as downloaded overlays.
   */
  recordLayers?: RecordFormLayer[];
  onUpdateRecordLayer?: (id: string, patch: RecordFormLayerPatch) => void;
  /** Restore per-form record layers to default visibility, stack, and paint. */
  onResetRecordLayers?: () => void;
}

/**
 * Wraps {@link MapComponentImpl} with {@link MapControlThemeProvider} so map
 * controls render correctly outside the mobile app's MUI theme.
 */
export const MapComponent = (props: MapComponentProps) => (
  <MapControlThemeProvider>
    <MapComponentImpl {...props} />
  </MapControlThemeProvider>
);

/** OpenLayers map with optional controls, GPS overlay, and layers panel. */
const MapComponentImpl = (props: MapComponentProps) => {
  const {onFullscreenChange, canChangeFullscreen} = props;

  // Defaults
  const showControls = props.showControls ?? true;
  const enableFullscreen = props.enableFullscreen ?? false;
  const autoFlyToCurrentLocation = props.autoFlyToCurrentLocation ?? true;
  const {isFullscreen, toggleFullscreen} = useMapFullscreen(
    enableFullscreen,
    canChangeFullscreen
  );
  const [map, setMap] = useState<Map | undefined>(undefined);
  const olMapRef = useRef<Map | undefined>(undefined);
  const mapMountedRef = useRef(true);
  const {layerErrors} = useContextualMapLayers(map);
  const [attribution, setAttribution] = useState<string | null>(null);
  const isOnline = useIsOnline();
  // Whether we have a live GPS fix (drives control button enablement)
  const [locationAvailable, setLocationAvailable] = useState<boolean>(false);
  const tileStore = useMemo(() => createTileStore(props.config), []);
  // Same layer instances are added to the map and driven by the layers panel
  const tileLayer = useMemo(() => {
    const layer = tileStore.getTileLayer();
    const prefs = readBaseMapLayersState();
    applyBaseMapLayerPaint(layer, prefs.vector, prefs.vector.visible);
    return layer;
  }, [tileStore]);
  const satelliteLayer = useMemo(() => {
    if (!tileStore.hasSatellite()) {
      return undefined;
    }
    const layer = tileStore.getSatelliteLayer();
    if (!layer) {
      return undefined;
    }
    const prefs = readBaseMapLayersState();
    applyBaseMapLayerPaint(
      layer,
      prefs.satellite,
      prefs.satellite.visible && navigator.onLine
    );
    return layer;
  }, [tileStore]);
  const {
    baseLayers,
    updateBaseLayer,
    resetBaseLayers,
    vectorVisible,
    satelliteVisible,
  } = useBaseMapLayers(tileLayer, satelliteLayer, isOnline);
  useBaseMapTileLoads(map, tileLayer, satelliteLayer);

  // Report fullscreen changes before paint so host overlays can
  // coordinate their scroll-lock behaviour.
  useLayoutEffect(() => {
    onFullscreenChange?.(isFullscreen);
  }, [isFullscreen, onFullscreenChange]);

  useEffect(() => {
    const vectorAttribution = tileStore.getAttribution() as unknown as string;
    setAttribution(
      topVisibleAttribution(
        [
          {
            visible: satelliteVisible,
            zIndex:
              baseLayers.find(layer => layer.id === BASE_MAP_SATELLITE_ID)
                ?.zIndex ?? 0,
            attribution: tileStore.getSatelliteAttribution(),
          },
          {
            visible: vectorVisible,
            zIndex:
              baseLayers.find(layer => layer.id === BASE_MAP_VECTOR_ID)
                ?.zIndex ?? 0,
            attribution: vectorAttribution,
          },
        ],
        vectorAttribution
      )
    );
  }, [tileStore, baseLayers, vectorVisible, satelliteVisible]);

  // Use the custom hook for location which we only need if we don't have a center or extent
  // passed in props
  const {data: currentPosition} = useCurrentLocation();

  const positionLayerRef = useRef<VectorLayer>();
  const watchIdRef = useRef<string | null>(null);
  const liveLocationRef = useRef<Position | null>(null);
  // Keep sensor updates out of React state so each reading does not rerender the map.
  // Refs let createLiveCursorFeatures (captured once) read the latest sample.
  const compassHeadingRef = useRef<number | null>(null);
  const compassReferenceRef = useRef<CompassReference | null>(null);
  const liveCursorRef = useRef<{
    // Update the live marker from a GPS fix.
    updateCursorLocation: (position: Position) => void;
    // Redraw the bearing triangle from the latest compass/GPS values.
    updateHeadingTriangle: () => void;
  } | null>(null);

  /** Update map refs and redraw the triangle for each compass sample. */
  const handleHeadingChange = useCallback(
    ({headingDeg, reference}: DeviceHeadingUpdate) => {
      compassHeadingRef.current = headingDeg;
      compassReferenceRef.current = reference;
      liveCursorRef.current?.updateHeadingTriangle();
    },
    []
  );

  // Starts the compass handling logic, and retrieves the requestWebPermission function
  const {requestWebPermission} = useDeviceHeading(handleHeadingChange);

  const hasInitialisedViewRef = useRef(false);
  const hasHandledFirstCurrentLocationRef = useRef(false);

  /**
   * Initializes the map instance with base tile layers and zoom controls.
   * Adds the live cursor layer and sets up GPS tracking.
   *
   * @param element The HTML element to attach the map to
   * @returns The initialized OpenLayers Map instance
   */
  const createMap = useCallback(async (element: HTMLElement): Promise<Map> => {
    setAttribution(tileStore.getAttribution() as unknown as string);
    const layers = [tileLayer];

    // if we're offline, limit the zoom level to 12 so that we don't go
    // off map.
    // TODO: Could also limit the extent to that covered by the offline
    // map.

    // Add satellite layer if configured
    if (satelliteLayer) {
      layers.push(satelliteLayer);
    }

    const view = new View({
      projection: defaultMapProjection,
      zoom: props.zoom || MIN_ZOOM,
      minZoom: 0,
      maxZoom: MAX_ZOOM,
    });

    const theMap = new PrioritizedTileMap({
      target: element,
      layers,
      view: view,
      // All map controls are React components rendered in the overlay -
      // no OpenLayers controls
      controls: [],
    });

    // create the live cursor layer
    const liveCursor = createLiveCursorFeatures(theMap);
    liveCursorRef.current = liveCursor;

    // ~1 Hz live cursor. Capacitor reads these options differently per platform:
    // - Android (plugin >= 7.1): `timeout` is the fused-location interval, and
    //   `minimumUpdateInterval` is a hard floor. The plugin default floor is
    //   5000 ms, which is what made the marker lag. On a watch, `timeout` is
    //   not a wait deadline (that meaning applies to getCurrentPosition).
    // - iOS: both interval fields are ignored. CLLocationManager delivers on
    //   its own cadence, typically ~1 Hz while moving and slower when still.
    // - Web: `minimumUpdateInterval` is ignored. `timeout` is the browser's
    //   max wait for a fix, not an interval; the browser chooses the rate.
    // `coords.heading` is GPS course-over-ground and only changes with a fix.
    // The bearing triangle prefers the device compass and uses GPS as fallback.
    const startWatch = () => {
      let hasEnded = false;
      Geolocation.watchPosition(
        {
          enableHighAccuracy: true,
          timeout: 1000,
          maximumAge: 0,
          minimumUpdateInterval: 1000,
        },
        (position, err) => {
          if (!mapMountedRef.current || hasEnded) {
            return;
          }

          if (err) {
            logWarn('Geolocation error:', err.message || err);
            setLocationAvailable(false);
            // After an error iOS gives no more locations to anything in the app,
            // including a GPS track, until every watch has been cleared.
            if (Capacitor.getPlatform() === 'ios') {
              hasEnded = true;
              if (watchIdRef.current !== null) {
                clearGpsWatch(watchIdRef.current);
                watchIdRef.current = null;
              }
              setTimeout(() => {
                if (mapMountedRef.current) startWatch();
              }, IOS_WATCH_RESTART_MS);
            }
            return;
          }
          if (position) {
            liveLocationRef.current = position;
            liveCursor.updateCursorLocation(position);
            // Persist so the next map open uses this location instead of Sydney
            saveLastLocation([
              position.coords.longitude,
              position.coords.latitude,
            ]);
            setLocationAvailable(true);
          }
        }
      )
        .then(id => {
          if (!mapMountedRef.current || hasEnded) {
            clearGpsWatch(id);
            return;
          }

          watchIdRef.current = id;
        })
        .catch(error => {
          logWarn('Failed to start GPS watch:', error);
        });
    };
    startWatch();

    return theMap;
  }, []);

  // Clean up the location watcher and any still-queued tile fetches.
  useEffect(() => {
    mapMountedRef.current = true;
    return () => {
      mapMountedRef.current = false;
      if (watchIdRef.current !== null) {
        clearGpsWatch(watchIdRef.current);
        watchIdRef.current = null;
      }
      const theMap = olMapRef.current;
      if (!theMap) {
        return;
      }
      stopAllTileLoads(theMap);
      theMap.setTarget(undefined);
      olMapRef.current = undefined;
    };
  }, []);

  // Enable or disable user map navigation while leaving non-navigation
  // interactions, such as drawing, unaffected.
  useEffect(() => {
    if (!map || props.lockNavigation === undefined) {
      return;
    }

    map.getInteractions().forEach(interaction => {
      if (
        interaction instanceof DragPan ||
        interaction instanceof MouseWheelZoom ||
        interaction instanceof DoubleClickZoom ||
        interaction instanceof PinchZoom ||
        interaction instanceof PinchRotate ||
        interaction instanceof KeyboardPan ||
        interaction instanceof KeyboardZoom
      ) {
        interaction.setActive(!props.lockNavigation);
      }
    });
  }, [map, props.lockNavigation]);

  /**
   * Apply the configured extent/center to the map view.
   *
   * The first run establishes the initial view:
   * - extent takes priority over center, otherwise the cached/fallback location is used.
   * - Initial view positioning is applied immediately without animation.
   *
   * On later runs, changes to extent or center use the profile camera
   * animation (disabled on native) and wipe in-flight tiles like a zoom.
   * If either is cleared, the current map position is preserved.
   */
  useEffect(() => {
    if (!map) {
      return;
    }

    const view = map.getView();
    const isInitialView = !hasInitialisedViewRef.current;

    // Track the initial view separately from later prop changes.
    if (isInitialView) {
      hasInitialisedViewRef.current = true;
    }

    // Extent takes priority over center. Later extent changes are animated.
    if (props.extent) {
      const duration = isInitialView
        ? undefined
        : startProgrammaticCameraMove(map);
      view.fit(
        transformExtent(props.extent, 'EPSG:4326', view.getProjection()),
        {
          padding: MAP_VIEW_FIT_PADDING_PX,
          maxZoom: props.zoom,
          duration,
        }
      );

      return;
    }

    if (props.center) {
      const center = transform(props.center, 'EPSG:4326', defaultMapProjection);

      // Apply the configured center immediately on first load, then animate changes.
      if (isInitialView) {
        view.setCenter(center);
      } else {
        moveViewCenter(view, center, startProgrammaticCameraMove(map));
      }

      return;
    }

    // Only use the cached/fallback position when the map first opens.
    // If center/extent is later cleared, preserve the current map view.
    if (isInitialView) {
      const initialCenter = loadLastLocation() ?? FALLBACK_MAP_CENTER;

      view.setCenter(
        transform(initialCenter, 'EPSG:4326', defaultMapProjection)
      );
    }
  }, [map, props.center, props.extent, props.zoom]);

  // Optionally auto-fly to the first valid current GPS location.
  useEffect(() => {
    if (
      !map ||
      !autoFlyToCurrentLocation ||
      !currentPosition ||
      hasHandledFirstCurrentLocationRef.current
    ) {
      return;
    }

    const coords = getCoordinates(currentPosition);
    if (!coords) {
      return;
    }

    // Only handle the first successful current location result.
    // Later location updates only update the GPS marker, not the map view.
    hasHandledFirstCurrentLocationRef.current = true;

    moveViewCenter(
      map.getView(),
      transform(coords, 'EPSG:4326', defaultMapProjection),
      startProgrammaticCameraMove(map)
    );
  }, [map, currentPosition, autoFlyToCurrentLocation]);

  /**
   * Create the live GPS overlay and its independent GPS/compass update handlers.
   *
   * @param theMap - Map that owns the overlay layer.
   * @returns Updaters for GPS position and heading changes.
   */
  const createLiveCursorFeatures = (theMap: Map) => {
    // Clean up before re-adding
    if (positionLayerRef.current) {
      theMap.removeLayer(positionLayerRef.current);
      positionLayerRef.current.getSource()?.clear();
      positionLayerRef.current = undefined;
    }

    const positionSource = new VectorSource();
    // The heading triangle offset is in map units sized to a fixed pixel gap.
    // Rebuild during zoom gestures and animations so that gap stays constant
    // instead of snapping when the gesture ends.
    const layer = new VectorLayer({
      source: positionSource,
      zIndex: GPS_CURSOR_LAYER_Z_INDEX,
      updateWhileAnimating: true,
      updateWhileInteracting: true,
    });
    theMap.addLayer(layer);
    positionLayerRef.current = layer;

    const dotFeature = new Feature(new Point([0, 0]));
    dotFeature.setStyle(
      new Style({
        image: new CircleStyle({
          radius: 14,
          fill: new Fill({color: '#1a73e8'}),
          stroke: new Stroke({color: '#A19F9FFF', width: 3}),
        }),
      })
    );
    const triangleFeature = new Feature(new Point([0, 0]));
    // An empty style array hides the feature without using the layer's default style.
    triangleFeature.setStyle([]);

    // Use a polygon instead of CircleStyle to avoid oversized
    // canvas allocations at high zoom levels.
    const accuracyFeature = new Feature<Polygon>();
    accuracyFeature.setStyle(
      new Style({
        fill: new Fill({color: 'rgba(100, 149, 237, 0.1)'}),
        stroke: new Stroke({color: 'rgba(100, 149, 237, 0.4)', width: 1}),
        // Keep the accuracy overlay above the dot and triangle, as before.
        zIndex: 1,
      })
    );
    positionSource.addFeatures([dotFeature, triangleFeature, accuracyFeature]);

    // Last projected GPS position. Compass ticks reuse this so the triangle
    // can move without waiting for the next watchPosition callback.
    let lastMapCoords: [number, number] | null = null;
    let magneticDeclinationDeg: number | undefined;
    let headingRadians = 0;
    let reliableGpsHeading: number | null = null;
    let displayedHeadingDeg: number | null = null;

    const triangleImage = new RegularShape({
      points: 3,
      radius: 12,
      // angle PI draws one point facing down; add PI so heading 0 points north.
      rotation: Math.PI,
      // Default is screen-fixed, which leaves the marker pointing the
      // same way after the user rotates the map.
      rotateWithView: true,
      angle: Math.PI,
      fill: new Fill({color: '#1a73e8'}),
      stroke: new Stroke({color: 'white', width: 2}),
    });

    const triangleStyle = new Style({
      image: triangleImage,
      geometry: () => {
        const coords = lastMapCoords;
        if (!coords) {
          return new Point([0, 0]);
        }
        const resolution = theMap.getView().getResolution() ?? 1;
        return new Point(
          headingIndicatorCoordinate(coords, headingRadians, resolution)
        );
      },
    });

    /** Resolve the current bearing and update the map marker. */
    const updateHeadingTriangle = () => {
      const coords = lastMapCoords;
      const headingDeg = displayHeadingDegrees({
        compass: compassHeadingRef.current,
        gps: reliableGpsHeading,
        compassReference: compassReferenceRef.current,
        latitude: liveLocationRef.current?.coords.latitude,
        longitude: liveLocationRef.current?.coords.longitude,
        magneticDeclinationDeg,
      });

      // Hide the triangle when neither compass nor GPS provides a usable bearing.
      if (!coords || headingDeg == null) {
        if (displayedHeadingDeg !== null) {
          triangleFeature.setStyle([]);
          // Resetting to null also ensures the triangle reappears when a valid heading
          // becomes available, even if it is the same bearing as before.
          displayedHeadingDeg = null;
        }
        return;
      }

      // Avoid unnecessary updates when the bearing is unchanged.
      if (headingDeg === displayedHeadingDeg) {
        return;
      }

      headingRadians = (headingDeg * Math.PI) / 180;
      triangleImage.setRotation(headingRadians + Math.PI);
      triangleFeature.setStyle(triangleStyle);
      displayedHeadingDeg = headingDeg;
    };

    // Last rendered accuracy fix: [longitude, latitude, accuracy in metres].
    let lastAccuracyFix: [number, number, number] | undefined;

    /** Hide the polygon and allow the next valid fix to restore it. */
    const clearCursorAccuracy = () => {
      if (lastAccuracyFix) {
        accuracyFeature.setGeometry(undefined);
        lastAccuracyFix = undefined;
      }
    };

    /**
     * Update the accuracy polygon only when the GPS position or accuracy changes.
     * OpenLayers handles scaling during zooming.
     */
    const updateCursorAccuracy = (
      longitude: number,
      latitude: number,
      accuracy: number
    ) => {
      if (!Number.isFinite(accuracy) || accuracy <= 0) {
        clearCursorAccuracy();
        return;
      }
      if (
        lastAccuracyFix?.[0] === longitude &&
        lastAccuracyFix[1] === latitude &&
        lastAccuracyFix[2] === accuracy
      ) {
        return;
      }

      // Create the accuracy polygon using real-world distances before projection.
      const polygon = circular([longitude, latitude], accuracy, 64);
      polygon.transform('EPSG:4326', theMap.getView().getProjection());
      if (!polygon.getExtent().every(Number.isFinite)) {
        clearCursorAccuracy();
        return;
      }
      accuracyFeature.setGeometry(polygon);
      lastAccuracyFix = [longitude, latitude, accuracy];
    };

    /**
     * Update the GPS position, declination, heading marker, and accuracy circle.
     */
    const updateCursorLocation = (position: Position) => {
      const {longitude, latitude, accuracy} = position.coords;
      if (
        !Number.isFinite(longitude) ||
        !Number.isFinite(latitude) ||
        Math.abs(longitude) > 180 ||
        Math.abs(latitude) > 90
      ) {
        clearCursorAccuracy();
        return;
      }

      const coords = transform(
        [longitude, latitude],
        'EPSG:4326',
        theMap.getView().getProjection()
      ) as [number, number];
      lastMapCoords = coords;

      // Keep both features anchored to the live GPS position. OpenLayers uses
      // the feature geometry for spatial indexing and visibility checks; the
      // triangle style applies its screen-sized heading offset separately.
      dotFeature.setGeometry(new Point(coords));
      triangleFeature.setGeometry(new Point(coords));

      // Declination changes with location, so compute it on GPS updates only.
      magneticDeclinationDeg = magneticDeclination(
        position.coords.latitude,
        position.coords.longitude
      );

      const {heading, speed} = position.coords;
      if (
        speed != null &&
        Number.isFinite(speed) &&
        speed >= GPS_HEADING_MIN_SPEED_MPS &&
        isFiniteHeading(heading)
      ) {
        reliableGpsHeading = heading;
      } else {
        // Do not present an old course as the current direction while stationary.
        reliableGpsHeading = null;
      }

      // Reuse the existing marker styles; compass updates only change the
      // triangle rotation, without recreating the blue-dot style.
      updateHeadingTriangle();

      updateCursorAccuracy(longitude, latitude, accuracy);
    };

    return {updateCursorLocation, updateHeadingTriangle};
  };

  // Center the map on the current location
  const centerMap = () => {
    if (map && liveLocationRef.current) {
      const coords = getCoordinates(liveLocationRef.current);

      if (coords) {
        moveViewCenter(
          map.getView(),
          transform(coords, 'EPSG:4326', defaultMapProjection),
          startProgrammaticCameraMove(map)
        );
      }
    }
  };

  // callback to add the map to the DOM
  // here is where we actually create the map if it doesn't exist already
  const refCallback = useCallback(
    (element: HTMLElement | null) => {
      if (element === null) {
        const theMap = olMapRef.current ?? map;
        if (theMap) {
          stopAllTileLoads(theMap);
          theMap.setTarget(undefined);
        }
        return;
      }

      if (!map) {
        // First render - create new map
        createMap(element).then((theMap: Map) => {
          if (!mapMountedRef.current || !element.isConnected) {
            stopAllTileLoads(theMap);
            theMap.setTarget(undefined);
            return;
          }
          olMapRef.current = theMap;
          setMap(theMap);
          props.parentSetMap(theMap);
        });
      } else if (element !== map.getTarget()) {
        // Subsequent renders - only set target if it has changed
        map.setTarget(element);
      }
    },
    [map, createMap]
  );

  // Keep the OpenLayers canvas in sync with its container size (OL doesn't
  // observe container resizes itself). Also refresh after entering or leaving
  // full-screen so tiles fill the new viewport immediately.
  useEffect(() => {
    if (!map) return;
    const target = map.getTargetElement();
    if (!target) return;
    const observer = new ResizeObserver(() => map.updateSize());
    observer.observe(target);
    const frame = requestAnimationFrame(() => map.updateSize());
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [map, isFullscreen]);

  // Handler for the "use current location" control (map picker only)
  const setSelectionAsCurrentLocation =
    props.additionalControls?.setSelectionAsCurrentLocation;
  const handleUseCurrentLocation = () => {
    if (liveLocationRef.current && setSelectionAsCurrentLocation) {
      const coords = transform(
        [
          liveLocationRef.current.coords.longitude,
          liveLocationRef.current.coords.latitude,
        ],
        'EPSG:4326',
        defaultMapProjection
      );
      setSelectionAsCurrentLocation(new Point(coords));
    }
  };

  const showOverlay = showControls || props.topOverlay || enableFullscreen;
  const showTopRight =
    enableFullscreen || (showControls && !!setSelectionAsCurrentLocation);

  return (
    <Box
      role={isFullscreen ? 'dialog' : undefined}
      aria-modal={isFullscreen || undefined}
      aria-label={isFullscreen ? 'Full screen map' : undefined}
      sx={theme => ({
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        width: '100%',
        minHeight: 0,
        minWidth: 0,
        ...(isFullscreen && {
          position: 'fixed',
          inset: 0,
          zIndex: theme.zIndex.modal,
          backgroundColor: theme.palette.background.paper,
          overflow: 'hidden',
          pb: 'env(safe-area-inset-bottom, 0px)',
        }),
      })}
    >
      <Box sx={{position: 'relative', flex: 1, minHeight: 0, width: '100%'}}>
        <Box
          ref={refCallback} // will create the map
          // iOS Safari DeviceOrientationEvent.requestPermission needs a gesture
          // (pointerup/touchend/click; touch pointerdown does not grant activation).
          onPointerUp={requestWebPermission}
          sx={{
            height: '100%',
            width: '100%',
          }}
        />
        {map && showOverlay && (
          <MapControlsOverlay
            insetSafeArea={isFullscreen}
            topContent={
              <>
                {props.topOverlay}
                {showControls && (
                  <ContextualLayersControl
                    map={map}
                    baseLayers={baseLayers}
                    onUpdateBaseLayer={updateBaseLayer}
                    onResetBaseLayers={resetBaseLayers}
                    recordLayers={props.recordLayers}
                    onUpdateRecordLayer={props.onUpdateRecordLayer}
                    onResetRecordLayers={props.onResetRecordLayers}
                    layerErrors={layerErrors}
                  />
                )}
              </>
            }
            topRight={
              showTopRight && (
                <>
                  {enableFullscreen && (
                    <FullscreenControl
                      isFullscreen={isFullscreen}
                      onToggle={toggleFullscreen}
                    />
                  )}
                  {showControls && setSelectionAsCurrentLocation && (
                    <UseCurrentLocationControl
                      onSetPoint={handleUseCurrentLocation}
                      locationAvailable={locationAvailable}
                    />
                  )}
                </>
              )
            }
            bottomRight={
              showControls && (
                <MapControlStack>
                  <CompassControl map={map} />
                  <CenterOnLocationControl
                    onCenter={centerMap}
                    locationAvailable={locationAvailable}
                  />
                  <ZoomControl map={map} />
                </MapControlStack>
              )
            }
          />
        )}
      </Box>
      {attribution && (
        <Box
          component="div"
          dangerouslySetInnerHTML={{__html: attribution}}
          sx={mapAttributionSx}
        />
      )}
    </Box>
  );
};
